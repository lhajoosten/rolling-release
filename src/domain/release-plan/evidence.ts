import { parseDraftSummaryReceipt } from "./draft-summary.ts";
import { repositoryIdentity, branchIdentity } from "./identity.ts";
import { decodeNormalizations } from "./normalization.ts";
import { isFullGitObjectId } from "../git/object-id.ts";
import { canonicalJson } from "./planner.ts";
import type {
  NativePullRequestEvidence,
  OriginalCommitCorroboration,
  OriginalCommitEvidence,
  PublishedReleaseEvidence,
  ReleaseLandingKind,
  ReleasePlanBlockerCode,
  ReleasePlanEvidence,
} from "./model.ts";

export class ReleasePlanEvidenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReleasePlanEvidenceError";
  }
}

export class ReleaseEvidenceCollectionError extends Error {
  readonly code: ReleasePlanBlockerCode;

  constructor(code: ReleasePlanBlockerCode, message: string) {
    super(message);
    this.name = "ReleaseEvidenceCollectionError";
    this.code = code;
  }
}

const landingKinds = new Set<string>(["squash", "merge", "stacked-squash", "rebase"]);
const commitObjectPattern = /^(?:[a-f0-9]{2})+$/u;
const maxCommitObjectBytes = 1024 * 1024;
const utcTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

function isLandingKind(value: unknown): value is ReleaseLandingKind {
  return typeof value === "string" && landingKinds.has(value);
}

function optionalText(value: unknown, path: string): string | null {
  return value === null ? null : text(value, path);
}

function invalid(message: string): never {
  throw new ReleasePlanEvidenceError(message);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    invalid(`${path} must be an object`);
  return Object.fromEntries(Object.entries(value));
}

function exact(value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> {
  const data = record(value, path);
  const keys = Object.keys(data);
  if (keys.length !== allowed.length || keys.some((key) => !allowed.includes(key)))
    invalid(`${path} has missing or unknown fields`);
  return data;
}

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim() !== value || value.length === 0)
    invalid(`${path} must be a non-empty exact string`);
  return value;
}

function oid(value: unknown, path: string): string {
  if (!isFullGitObjectId(value)) invalid(`${path} must be a full Git object ID`);
  return value;
}

function repository(value: unknown, path: string): string {
  const result = text(value, path);
  if (!repositoryIdentity(result, "source") && !repositoryIdentity(result, "ado"))
    invalid(path + " must be an exact provider repository");
  return result;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") invalid(`${path} must be a boolean`);
  return value;
}

function integer(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    invalid(`${path} must be a positive integer`);
  return value;
}

function shaArray(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) invalid(`${path} must be a non-empty array`);
  const result = value.map((item, index) => oid(item, `${path}[${String(index)}]`));
  if (new Set(result).size !== result.length) invalid(`${path} contains duplicate object IDs`);
  return result;
}

function utcTimestamp(value: unknown, path: string): string {
  const result = text(value, path);
  if (!utcTimestampPattern.test(result) || !Number.isFinite(Date.parse(result)))
    invalid(`${path} must be an exact UTC timestamp`);
  return result;
}

function date(value: unknown): string {
  const result = text(value, "date");
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(result);
  if (!match?.[1] || !match[2] || !match[3]) invalid("date must be YYYY-MM-DD");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day)
    invalid("date is not a calendar date");
  return result;
}

function publishedRelease(value: unknown, index: number): PublishedReleaseEvidence {
  const path = `publishedReleases[${String(index)}]`;
  const data = exact(value, path, ["tag", "targetOid", "draft", "prerelease"]);
  return {
    tag: text(data.tag, `${path}.tag`),
    targetOid: oid(data.targetOid, `${path}.targetOid`),
    draft: boolean(data.draft, `${path}.draft`),
    prerelease: boolean(data.prerelease, `${path}.prerelease`),
  };
}

function corroboration(value: unknown, path: string): OriginalCommitCorroboration {
  const data = record(value, path);
  if (data.kind === "local-git") {
    exact(value, path, ["kind"]);
    return { kind: "local-git" };
  }
  if (data.kind === "captured") {
    const captured = exact(value, path, ["kind", "capturedAt", "repository", "commitObject"]);
    const commitObject = text(captured.commitObject, `${path}.commitObject`);
    if (!commitObjectPattern.test(commitObject) || commitObject.length > maxCommitObjectBytes * 2)
      invalid(`${path}.commitObject must be a bounded lowercase hex Git object`);
    return {
      kind: "captured",
      capturedAt: utcTimestamp(captured.capturedAt, `${path}.capturedAt`),
      repository: repository(captured.repository, `${path}.repository`),
      commitObject,
    };
  }
  return invalid(`${path}.kind must be local-git or captured`);
}

function originalCommit(value: unknown, path: string): OriginalCommitEvidence {
  const data = exact(value, path, [
    "sha",
    "subject",
    "author",
    "gitAuthor",
    "parents",
    "tree",
    "corroboration",
  ]);
  const gitAuthor = exact(data.gitAuthor, `${path}.gitAuthor`, ["name", "email"]);
  return {
    sha: oid(data.sha, `${path}.sha`),
    subject: text(data.subject, `${path}.subject`),
    author: text(data.author, `${path}.author`),
    gitAuthor: {
      name: text(gitAuthor.name, `${path}.gitAuthor.name`),
      email: text(gitAuthor.email, `${path}.gitAuthor.email`),
    },
    parents: shaArray(data.parents, `${path}.parents`),
    tree: oid(data.tree, `${path}.tree`),
    corroboration: corroboration(data.corroboration, `${path}.corroboration`),
  };
}

function pullRequest(value: unknown, index: number): NativePullRequestEvidence {
  const path = `pullRequests[${String(index)}]`;
  const data = exact(value, path, [
    "number",
    "state",
    "commitCount",
    "base",
    "head",
    "landingKind",
    "landings",
    "originalCommits",
    "requiredAction",
  ]);
  if (data.state !== "merged") invalid(`${path}.state must be merged`);
  const base = exact(data.base, `${path}.base`, ["repository", "ref", "sha"]);
  const head = exact(data.head, `${path}.head`, ["repository", "ref", "sha", "tree"]);
  const landingKind = data.landingKind;
  if (!isLandingKind(landingKind)) invalid(`${path}.landingKind is not supported`);
  const requiredAction = optionalText(data.requiredAction, `${path}.requiredAction`);
  if (!Array.isArray(data.originalCommits) || data.originalCommits.length === 0)
    invalid(`${path}.originalCommits must be a non-empty array`);
  const commitCount = integer(data.commitCount, `${path}.commitCount`);
  if (commitCount !== data.originalCommits.length)
    invalid(`${path}.commitCount must equal the originalCommits length`);

  const originalCommits = data.originalCommits.map((item, commitIndex) =>
    originalCommit(item, `${path}.originalCommits[${String(commitIndex)}]`),
  );
  // Rebase positions bind originals to landings. Other strategies describe a graph.
  if (landingKind !== "rebase")
    originalCommits.sort((left, right) =>
      left.sha === right.sha ? 0 : left.sha < right.sha ? -1 : 1,
    );

  return {
    number: integer(data.number, `${path}.number`),
    state: "merged",
    commitCount,
    base: {
      repository: repository(base.repository, `${path}.base.repository`),
      ref: text(base.ref, `${path}.base.ref`),
      sha: oid(base.sha, `${path}.base.sha`),
    },
    head: {
      repository: repository(head.repository, `${path}.head.repository`),
      ref: text(head.ref, `${path}.head.ref`),
      sha: oid(head.sha, `${path}.head.sha`),
      tree: oid(head.tree, `${path}.head.tree`),
    },
    landingKind,
    landings: shaArray(data.landings, `${path}.landings`),
    originalCommits,
    requiredAction,
  };
}

function evidenceProvider(provider: unknown) {
  if (provider !== "source" && provider !== "github" && provider !== "ado")
    invalid("evidence provider must be source, github or ado");
  return provider;
}

function optionalEvidence(data: Record<string, unknown>) {
  return {
    ...(Object.hasOwn(data, "normalizations")
      ? { normalizations: decodeNormalizations(data.normalizations) }
      : {}),
    ...(Object.hasOwn(data, "draftSummary")
      ? { draftSummary: parseDraftSummaryReceipt(data.draftSummary) ?? null }
      : {}),
  };
}

export function parseReleasePlanEvidence(value: unknown): ReleasePlanEvidence {
  const raw = record(value, "evidence");
  const optional = ["normalizations", "draftSummary"].filter((key) => Object.hasOwn(raw, key));
  const data = exact(raw, "evidence", [
    ...optional,
    "schema",
    "repository",
    "provider",
    "releaseBranch",
    "producer",
    "source",
    "date",
    "publishedReleases",
    "pullRequests",
  ]);
  if (data.schema !== 1) invalid("evidence schema must be 1");
  const provider = evidenceProvider(data.provider);
  if (!repositoryIdentity(data.repository, provider)) invalid("repository does not match provider");
  if (data.releaseBranch !== "main") invalid("evidence releaseBranch must be main");
  if (!Array.isArray(data.publishedReleases)) invalid("publishedReleases must be an array");
  if (!Array.isArray(data.pullRequests)) invalid("pullRequests must be an array");
  if (data.pullRequests.length > 1_000) invalid("pullRequests exceeds the supported range size");

  const byNumber = new Map<number, NativePullRequestEvidence>();
  const pullRequests = data.pullRequests
    .map((item, index) => {
      const pull = pullRequest(item, index);
      if (
        !repositoryIdentity(pull.base.repository, provider) ||
        !repositoryIdentity(pull.head.repository, provider) ||
        !branchIdentity(pull.base.ref) ||
        !branchIdentity(pull.head.ref)
      )
        invalid("Invalid native reference");
      const existing = byNumber.get(pull.number);
      if (existing !== undefined) {
        if (canonicalJson(existing) !== canonicalJson(pull))
          invalid(`pullRequests contains contradictory records for PR #${pull.number}`);
        return null;
      }
      byNumber.set(pull.number, pull);
      return pull;
    })
    .filter((pull): pull is NativePullRequestEvidence => pull !== null);

  return {
    schema: 1,
    ...optionalEvidence(data),
    repository: repository(data.repository, "repository"),
    provider,
    releaseBranch: "main",
    producer: oid(data.producer, "producer"),
    source: oid(data.source, "source"),
    date: date(data.date),
    publishedReleases: data.publishedReleases.map(publishedRelease),
    pullRequests,
  };
}
