import { gitObjectFormat, isFullGitObjectId } from "../git/object-id.ts";
import { parseStableVersion } from "../release-plan/planner.ts";
import type {
  LegacyCommitMapping,
  LegacyLandingMapping,
  LegacyProposalObservation,
  LegacyReview,
  LegacyReviewChange,
  LegacyReviewFile,
} from "./model.ts";

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const stableTagPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const states = new Set(["open", "ready", "approved", "stale", "merged", "closed"]);

function isLegacyState(value: unknown): value is LegacyProposalObservation["state"] {
  return typeof value === "string" && states.has(value);
}

function isLegacyTarget(value: string): value is LegacyLandingMapping["target"] {
  return value === "main" || stableTagPattern.test(value);
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

function exact(value: unknown, allowed: readonly string[]): Record<string, unknown> | null {
  const data = record(value);
  if (data === null) return null;
  const keys = Object.keys(data);
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key)) ? data : null;
}

function text(value: unknown, maximum = 1_048_576): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximum &&
    value.trim() === value &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
    ? value
    : null;
}

function multiline(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1_048_576) return null;
  const withoutBreaks = value.replace(/[\r\n\u2028\u2029]/gu, "");
  return /[\p{Cc}\p{Zl}\p{Zp}]/u.test(withoutBreaks) ? null : value;
}

function oid(value: unknown): string | null {
  return isFullGitObjectId(value) ? value : null;
}

function digest(value: unknown): string | null {
  return typeof value === "string" && digestPattern.test(value) ? value : null;
}

function path(value: unknown): string | null {
  const parsed = text(value);
  if (parsed === null) return null;
  return parsed.split("/").some((part) => part === "" || part === "." || part === "..")
    ? null
    : parsed;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function boolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function parseReviewChange(value: unknown): LegacyReviewChange | null {
  const data = exact(value, ["number", "title", "author", "requiredAction"]);
  if (data === null) return null;
  const number = positiveInteger(data.number);
  const title = multiline(data.title);
  const author = data.author === null ? null : text(data.author, 100);
  const requiredAction = data.requiredAction === null ? null : multiline(data.requiredAction);
  if (number === null || title === null || (data.author !== null && author === null)) return null;
  if (data.requiredAction !== null && requiredAction === null) return null;
  return { number, title, author, requiredAction };
}

function parseReviewFile(value: unknown): LegacyReviewFile | null {
  const data = exact(value, ["path", "sha256"]);
  if (data === null) return null;
  const filePath = path(data.path);
  // V1 wrote raw hex. Normalize it for comparison without changing the tracked record.
  const sha256 =
    typeof data.sha256 === "string" && /^[a-f0-9]{64}$/u.test(data.sha256)
      ? `sha256:${data.sha256}`
      : digest(data.sha256);
  return filePath === null || sha256 === null ? null : { path: filePath, sha256 };
}

function matchingFormat(reference: string, others: readonly string[]) {
  return others.every((candidate) => gitObjectFormat(candidate) === gitObjectFormat(reference));
}

function reviewIds(data: Record<string, unknown>) {
  const producer = oid(data.producer);
  const repository = text(data.repository);
  const baseline = oid(data.baseline);
  const source = oid(data.source);
  const version = text(data.version);
  if (
    producer === null ||
    repository === null ||
    !repositoryPattern.test(repository) ||
    data.branch !== "main" ||
    baseline === null ||
    source === null ||
    version === null ||
    parseStableVersion(version) === null
  )
    return null;
  if (!matchingFormat(producer, [baseline, source])) return null;

  return { producer, repository, baseline, source, version };
}

function reviewItems(data: Record<string, unknown>) {
  if (!Array.isArray(data.changes) || !Array.isArray(data.files)) return null;
  const changes: LegacyReviewChange[] = [];
  for (const item of data.changes) {
    const change = parseReviewChange(item);
    if (change === null) return null;
    changes.push(change);
  }
  const files: LegacyReviewFile[] = [];
  for (const item of data.files) {
    const file = parseReviewFile(item);
    if (file === null) return null;
    files.push(file);
  }
  if (new Set(files.map((file) => file.path)).size !== files.length) return null;
  const numbers = new Set<number>();
  for (const change of changes) {
    if (numbers.has(change.number)) return null;
    numbers.add(change.number);
  }

  return { changes, files };
}

function validProvider(value: unknown): value is "source" | "github" {
  return value === "source" || value === "github";
}
export function parseLegacyReview(value: unknown): LegacyReview | null {
  const data = exact(value, [
    "schema",
    "provider",
    "producer",
    "repository",
    "branch",
    "baseline",
    "source",
    "previousVersion",
    "changes",
    "version",
    "files",
  ]);
  if (data === null || data.schema !== 1) return null;
  if (!validProvider(data.provider)) return null;
  const ids = reviewIds(data);
  if (!ids) return null;
  const { producer, repository, baseline, source, version } = ids;
  const previousVersion = data.previousVersion === null ? null : text(data.previousVersion);
  if (
    data.previousVersion !== null &&
    (previousVersion === null || parseStableVersion(previousVersion) === null)
  )
    return null;
  const items = reviewItems(data);
  if (!items) return null;
  const { changes, files } = items;
  return {
    schema: 1,
    provider: data.provider,
    producer,
    repository,
    branch: "main",
    baseline,
    source,
    previousVersion,
    changes,
    version,
    files,
  };
}

function commitParents(data: Record<string, unknown>, sha: string, tree: string) {
  if (!Array.isArray(data.parents)) return null;
  const parents: string[] = [];
  for (const parent of data.parents) {
    const parsed = oid(parent);
    if (parsed === null) return null;
    parents.push(parsed);
  }
  if (new Set(parents).size !== parents.length) return null;
  if (gitObjectFormat(sha) !== gitObjectFormat(tree)) return null;
  for (const parent of parents) if (gitObjectFormat(parent) !== gitObjectFormat(sha)) return null;

  return parents;
}

function parseCommitMapping(value: unknown): LegacyCommitMapping | null {
  const data = exact(value, ["sha", "tree", "parents", "subject", "authorName", "authorEmail"]);
  if (data === null) return null;
  const sha = oid(data.sha);
  const tree = oid(data.tree);
  const subject = text(data.subject);
  const authorName = text(data.authorName);
  const authorEmail = text(data.authorEmail);
  if (
    sha === null ||
    tree === null ||
    subject === null ||
    authorName === null ||
    authorEmail === null
  )
    return null;
  const parents = commitParents(data, sha, tree);
  if (!parents) return null;
  return { sha, tree, parents, subject, authorName, authorEmail };
}

function landingIdentity(data: Record<string, unknown>) {
  const repository = text(data.repository);
  const pullRequest = positiveInteger(data.pullRequest);
  const target = text(data.target);
  const baseline = boolean(data.baseline);
  if (
    !repository ||
    !repositoryPattern.test(repository) ||
    pullRequest === null ||
    !target ||
    !isLegacyTarget(target) ||
    baseline === null
  )
    return null;
  return { repository, pullRequest, target, baseline };
}

function originalCommits(value: unknown, head: string) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const originals: LegacyCommitMapping[] = [];
  for (const item of value) {
    const original = parseCommitMapping(item);
    if (!original) return null;
    originals.push(original);
  }
  const ids = new Set(originals.map((item) => item.sha));
  if (ids.size !== originals.length || !ids.has(head)) return null;
  return originals;
}
export function parseLegacyLandingMapping(value: unknown): LegacyLandingMapping | null {
  const data = exact(value, [
    "schema",
    "repository",
    "pullRequest",
    "target",
    "baseline",
    "base",
    "head",
    "landing",
    "originals",
  ]);
  if (data === null || data.schema !== 1) return null;
  const identity = landingIdentity(data);
  if (!identity) return null;
  const { repository, pullRequest, target, baseline } = identity;
  const base = parseCommitMapping(data.base),
    head = parseCommitMapping(data.head),
    landing = parseCommitMapping(data.landing);
  if (!base || !head || !landing) return null;
  const originals = originalCommits(data.originals, head.sha);
  if (
    !originals ||
    !matchingFormat(
      base.sha,
      [head, landing, ...originals].map((commit) => commit.sha),
    )
  )
    return null;
  return {
    schema: 1,
    repository,
    pullRequest,
    target,
    baseline,
    base,
    head,
    landing,
    originals,
  };
}

export function parseLegacyMappings(value: unknown): LegacyLandingMapping[] | null {
  if (!Array.isArray(value)) return null;
  const mappings: LegacyLandingMapping[] = [];
  for (const item of value) {
    const mapping = parseLegacyLandingMapping(item);
    if (mapping === null) return null;
    mappings.push(mapping);
  }
  return mappings;
}

function optional<T>(value: unknown, parse: (item: unknown) => T | null) {
  return value === undefined ? undefined : parse(value);
}
export function parseLegacyObservation(value: unknown): LegacyProposalObservation | null {
  const data = record(value);
  if (data === null) return null;
  const keys = Object.keys(data);
  if (keys.some((key) => !["state", "head", "landing", "published"].includes(key))) return null;
  if (!isLegacyState(data.state)) return null;
  const head = optional(data.head, oid),
    landing = optional(data.landing, oid),
    published = optional(data.published, boolean);
  if (head === null || landing === null || published === null) return null;
  return {
    state: data.state,
    ...(head === undefined ? {} : { head }),
    ...(landing === undefined ? {} : { landing }),
    ...(published === undefined ? {} : { published }),
  };
}
