import { renderSubject } from "../domain/release-plan/normalization.ts";
import { createHash } from "node:crypto";

import { parseReleaseConfig, releaseConfigPath } from "../domain/config/release-config.ts";
import { parseGitCommitObject, type ParsedGitCommitObject } from "../domain/git/commit-object.ts";
import { gitObjectFormat, type GitObjectFormat } from "../domain/git/object-id.ts";
import {
  parseReleasePlanEvidence,
  ReleaseEvidenceCollectionError,
} from "../domain/release-plan/evidence.ts";
import {
  canonicalJson,
  compareVersions,
  isValidAuthor,
  isReleaseWrapper,
  nextVersion,
  parseConventionalSubject,
  parseStableVersion,
  renderReleaseNotes,
} from "../domain/release-plan/planner.ts";
import {
  makeReleasePlanBlocker,
  type ReleasePlanBlocker,
  type ReleasePlanBlockerCode,
  type ReleasePlanBlockerDetails,
  type NativePullRequestEvidence,
  type ReleasePlanChange,
  type ReleasePlanEvidence,
  type ReleasePlanProvider,
  type ReleasePlanResult,
  type OriginalCommitEvidence,
  type PublishedReleaseEvidence,
} from "../domain/release-plan/model.ts";
import {
  ReleaseGitReadError,
  type ReleaseGitCommit,
  type ReleaseGitSnapshot,
  type ReleaseGitTag,
  type ReleasePlanPorts,
} from "../ports/release-plan.ts";

export interface Baseline {
  readonly kind: "stable-tag" | "start-sha";
  readonly reference: string;
  readonly commitSha: string;
  readonly version: string | null;
}

interface PlanFacts {
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly producer: string;
  readonly source: string;
  readonly date: string;
  readonly objectFormat: GitObjectFormat | null;
  readonly baseline: Baseline | null;
  readonly range: readonly string[];
  readonly evidence: ReleasePlanEvidence | null;
  readonly config: ReturnType<typeof parseReleaseConfig> | null;
  readonly historicalChangelog: string | null;
}

type PlanOutcome =
  | {
      readonly status: "planned";
      readonly version: string;
      readonly title: string;
      readonly notes: string;
      readonly changelog: string;
      readonly changes: readonly ReleasePlanChange[];
      readonly blockers: readonly [];
    }
  | {
      readonly status: "pending" | "no-release";
      readonly version: null;
      readonly title: null;
      readonly notes: null;
      readonly changelog: null;
      readonly changes: readonly ReleasePlanChange[];
      readonly blockers: readonly [];
    }
  | {
      readonly status: "blocked";
      readonly version: null;
      readonly title: null;
      readonly notes: null;
      readonly changelog: null;
      readonly changes: readonly [];
      readonly blockers: readonly ReleasePlanBlocker[];
    };

interface BlockerInput {
  readonly code: ReleasePlanBlockerCode;
  readonly details?: ReleasePlanBlockerDetails;
}

type BlockerInputValue = ReleasePlanBlockerCode | BlockerInput;

const stableTagName = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const changelogPath = "CHANGELOG.md";

function blockerInput(value: BlockerInputValue): BlockerInput {
  return typeof value === "string" ? { code: value } : value;
}

function blockersFor(values: readonly BlockerInputValue[]): ReleasePlanBlocker[] {
  const unique = new Map<string, ReleasePlanBlocker>();
  for (const value of values) {
    const input = blockerInput(value);
    const blocker = makeReleasePlanBlocker(input.code, input.details);
    unique.set(canonicalJson(blocker), blocker);
  }
  return [...unique.values()].toSorted((left, right) => {
    if (left.code !== right.code) return left.code < right.code ? -1 : 1;
    if (left.message !== right.message) return left.message < right.message ? -1 : 1;
    return canonicalJson(left.details ?? {}) < canonicalJson(right.details ?? {}) ? -1 : 1;
  });
}

function verifyCapturedCommitObject(
  commit: OriginalCommitEvidence,
  format: GitObjectFormat,
): ParsedGitCommitObject | null {
  if (commit.corroboration.kind !== "captured") return null;
  const raw = Buffer.from(commit.corroboration.commitObject, "hex");
  if (raw.toString("hex") !== commit.corroboration.commitObject) return null;
  const hash = createHash(format === "sha1" ? "sha1" : "sha256");
  hash.update(`commit ${String(raw.length)}\u0000`);
  hash.update(raw);
  if (hash.digest("hex") !== commit.sha) return null;
  return parseGitCommitObject(raw.toString("utf8"));
}

function normalizeEvidence(evidence: ReleasePlanEvidence | null): unknown {
  if (evidence === null) return null;
  const published = new Map<string, ReleasePlanEvidence["publishedReleases"][number]>();
  for (const release of evidence.publishedReleases) published.set(canonicalJson(release), release);
  return {
    ...evidence,
    publishedReleases: [...published.values()].toSorted((left, right) => {
      if (left.tag !== right.tag) return left.tag < right.tag ? -1 : 1;
      if (left.targetOid !== right.targetOid) return left.targetOid < right.targetOid ? -1 : 1;
      if (left.draft !== right.draft) return left.draft ? -1 : 1;
      return left.prerelease === right.prerelease ? 0 : left.prerelease ? -1 : 1;
    }),
    pullRequests: [...evidence.pullRequests].toSorted((left, right) => left.number - right.number),
  };
}

function applicableEvidence(
  evidence: ReleasePlanEvidence,
  range: readonly string[],
): ReleasePlanEvidence {
  return {
    ...evidence,
    pullRequests: evidence.pullRequests.filter((pull) =>
      pull.landings.some((landing) => range.includes(landing)),
    ),
  };
}

function evidenceOids(evidence: ReleasePlanEvidence): string[] {
  const oids: string[] = [evidence.producer, evidence.source];
  for (const release of evidence.publishedReleases) oids.push(release.targetOid);
  for (const pull of evidence.pullRequests) {
    oids.push(pull.base.sha, pull.head.sha, pull.head.tree, ...pull.landings);
    for (const commit of pull.originalCommits)
      oids.push(commit.sha, commit.tree, ...commit.parents);
  }
  return oids;
}

function mixesObjectFormats(oids: readonly string[], expected: GitObjectFormat | null): boolean {
  if (expected === null) return false;
  return oids.some((oid) => gitObjectFormat(oid) !== expected);
}

function stableTags(tags: readonly ReleaseGitTag[], format: GitObjectFormat) {
  const stable: {
    name: string;
    commitSha: string;
    version: string;
    parsed: readonly [bigint, bigint, bigint];
  }[] = [];
  for (const tag of tags) {
    const match = stableTagName.exec(tag.name);
    if (!match?.[1] || !match[2] || !match[3]) continue;
    if (gitObjectFormat(tag.commitSha) !== format || gitObjectFormat(tag.objectSha) !== format)
      continue;
    const version = `${match[1]}.${match[2]}.${match[3]}`;
    const parsed = parseStableVersion(version);
    if (parsed === null) continue;
    stable.push({ name: tag.name, commitSha: tag.commitSha, version, parsed });
  }
  return stable.toSorted((left, right) => {
    const comparison = compareVersions(right.parsed, left.parsed);
    if (comparison !== 0) return comparison;
    if (left.commitSha === right.commitSha) return 0;
    return left.commitSha < right.commitSha ? -1 : 1;
  });
}

interface RangeSource extends Pick<ReleasePlanPorts, "git"> {
  readonly source: string;
  readonly tags: readonly ReleaseGitTag[];
  readonly format: GitObjectFormat;
}
type BaselineResolution = Pick<ReleaseRangeResolution, "baseline" | "blockers">;
function checkStableTargets(
  stable: ReturnType<typeof stableTags>,
  evidence: Pick<ReleasePlanEvidence, "publishedReleases">,
): BaselineResolution | null {
  const targets = new Map<string, string>();
  for (const tag of stable) {
    if (targets.has(tag.name) && targets.get(tag.name) !== tag.commitSha)
      return { baseline: null, blockers: ["BASELINE_EVIDENCE_CONFLICT"] };
    targets.set(tag.name, tag.commitSha);
  }
  for (const release of evidence.publishedReleases) {
    if (release.draft || release.prerelease || !stableTagName.test(release.tag)) continue;
    if (targets.get(release.tag) !== release.targetOid)
      return { baseline: null, blockers: ["BASELINE_EVIDENCE_CONFLICT"] };
  }

  return null;
}

async function bootstrap(
  ports: RangeSource,
  config: ReturnType<typeof parseReleaseConfig>,
): Promise<BaselineResolution> {
  const { format, source } = ports;
  const startSha = config.startSha;
  if (startSha === undefined) return { baseline: null, blockers: ["BASELINE_MISSING"] };
  if (gitObjectFormat(startSha) !== format)
    return { baseline: null, blockers: ["OBJECT_FORMAT_MISMATCH"] };
  if (startSha === source || !(await ports.git.isAncestor(startSha, source)))
    return { baseline: null, blockers: ["BASELINE_UNREACHABLE"] };
  return {
    baseline: { kind: "start-sha", reference: startSha, commitSha: startSha, version: null },
    blockers: [],
  };
}

async function checkAncestry(
  ports: RangeSource,
  reachable: ReturnType<typeof stableTags>,
): Promise<BaselineResolution | null> {
  for (let index = 1; index < reachable.length; index++) {
    const higher = reachable[index - 1];
    const lower = reachable[index];
    if (
      higher === undefined ||
      lower === undefined ||
      !(await ports.git.isAncestor(lower.commitSha, higher.commitSha))
    )
      return { baseline: null, blockers: ["BASELINE_AMBIGUOUS"] };
  }

  return null;
}

async function resolveBaseline(
  ports: RangeSource,
  config: ReturnType<typeof parseReleaseConfig>,
  evidence: Pick<ReleasePlanEvidence, "publishedReleases">,
): Promise<BaselineResolution> {
  const { source, tags, format } = ports;
  const stable = stableTags(tags, format);
  const conflict = checkStableTargets(stable, evidence);
  if (conflict) return conflict;
  if (stable.length === 0) {
    return bootstrap(ports, config);
  }

  const reachable: typeof stable = [];
  for (const tag of stable) {
    if (await ports.git.isAncestor(tag.commitSha, source)) reachable.push(tag);
  }

  const invalid = await checkAncestry(ports, reachable);
  if (invalid) return invalid;
  const selected = reachable[0];
  if (selected === undefined) return { baseline: null, blockers: ["BASELINE_UNREACHABLE"] };
  const reachableCommits = new Set(reachable.map((tag) => tag.commitSha));
  for (const tag of stable) {
    if (!reachableCommits.has(tag.commitSha) && compareVersions(tag.parsed, selected.parsed) >= 0)
      return { baseline: null, blockers: ["BASELINE_AMBIGUOUS"] };
  }
  return {
    baseline: {
      kind: "stable-tag",
      reference: selected.name,
      commitSha: selected.commitSha,
      version: selected.version,
    },
    blockers: [],
  };
}

export interface ReleaseRangeResolution {
  readonly baseline: Baseline | null;
  readonly range: readonly string[];
  readonly blockers: readonly ReleasePlanBlockerCode[];
}

/** Resolve the exact range once for both live collection and captured replay. */
export async function resolveReleaseRange(
  ports: RangeSource,
  config: ReturnType<typeof parseReleaseConfig>,
  publishedReleases: readonly PublishedReleaseEvidence[],
): Promise<ReleaseRangeResolution> {
  const { source, format } = ports;
  const resolution = await resolveBaseline(ports, config, { publishedReleases });
  if (resolution.baseline === null)
    return { baseline: null, range: [], blockers: resolution.blockers };
  const range = await ports.git.readFirstParentRange(resolution.baseline.commitSha, source);
  if (range === null || mixesObjectFormats(range, format) || new Set(range).size !== range.length)
    return { baseline: resolution.baseline, range: [], blockers: ["GIT_UNAVAILABLE"] };
  if (range.length === 0 && resolution.baseline.commitSha !== source)
    return { baseline: resolution.baseline, range: [], blockers: ["GIT_UNAVAILABLE"] };
  if (range.length > 0 && range.at(-1) !== source)
    return { baseline: resolution.baseline, range, blockers: ["ASSOCIATION_CONFLICT"] };
  return { baseline: resolution.baseline, range, blockers: [] };
}

function membershipBlocked(
  code: ReleasePlanBlockerCode,
  details?: ReleasePlanBlockerDetails,
): BlockerInput {
  return details === undefined ? { code } : { code, details };
}

function sameOidList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function verifyOriginalHistory(
  pull: ReleasePlanEvidence["pullRequests"][number],
): BlockerInput | null {
  const commits = new Map(pull.originalCommits.map((commit) => [commit.sha, commit]));

  const pending = [pull.head.sha];
  const visited = new Set<string>();
  let reachedBase = false;
  while (pending.length > 0) {
    const sha = pending.pop();
    if (sha === undefined) continue;
    if (sha === pull.base.sha) {
      reachedBase = true;
      continue;
    }

    if (visited.has(sha)) continue;
    visited.add(sha);
    const commit = commits.get(sha);
    if (commit === undefined) return membershipBlocked("ASSOCIATION_CONFLICT");
    pending.push(...commit.parents);
  }
  if (!reachedBase || visited.size !== pull.originalCommits.length)
    return membershipBlocked("ASSOCIATION_CONFLICT");
  return null;
}

function originalMatches(
  commit: OriginalCommitEvidence,
  original: ParsedGitCommitObject | ReleaseGitCommit,
): boolean {
  return (
    original.tree === commit.tree &&
    original.subject === commit.subject &&
    original.authorName === commit.gitAuthor.name &&
    original.authorEmail === commit.gitAuthor.email &&
    sameOidList(original.parents, commit.parents)
  );
}

async function verifyOriginal(
  ports: ReleasePlanPorts,
  commit: OriginalCommitEvidence,
  repository: string,
  format: GitObjectFormat,
): Promise<BlockerInput | null> {
  if (commit.corroboration.kind === "captured") {
    const captured = verifyCapturedCommitObject(commit, format);
    if (
      !captured ||
      commit.corroboration.repository !== repository ||
      !originalMatches(commit, captured)
    )
      return membershipBlocked("ASSOCIATION_CONFLICT");
    return null;
  }
  const git = await ports.git.readCommit(commit.sha);
  if (git === null)
    return membershipBlocked("MISSING_ORIGINAL_EVIDENCE", { commitSha: commit.sha });
  if (
    git.sha !== commit.sha ||
    gitObjectFormat(git.sha) !== format ||
    !originalMatches(commit, git)
  )
    return membershipBlocked("ASSOCIATION_CONFLICT");
  return null;
}

async function verifyOriginalCommits(
  ports: ReleasePlanPorts,
  pull: ReleasePlanEvidence["pullRequests"][number],
  format: GitObjectFormat,
): Promise<BlockerInput | null> {
  const head = pull.originalCommits.find((commit) => commit.sha === pull.head.sha);
  if (head === undefined || head.tree !== pull.head.tree)
    return membershipBlocked("ASSOCIATION_CONFLICT");

  for (const commit of pull.originalCommits) {
    const blocker = await verifyOriginal(ports, commit, pull.head.repository, format);
    if (blocker) return blocker;
  }
  return verifyOriginalHistory(pull) ?? verifyOriginalRange(ports, pull);
}

function verifyRebaseChain(pull: NativePullRequestEvidence): BlockerInput | null {
  let parent = pull.base.sha;
  for (const commit of pull.originalCommits) {
    if (commit.parents.length !== 1 || commit.parents[0] !== parent)
      return membershipBlocked("ASSOCIATION_CONFLICT");
    parent = commit.sha;
  }
  if (parent !== pull.head.sha) return membershipBlocked("ASSOCIATION_CONFLICT");
  return null;
}

async function verifyOriginalRange(
  ports: ReleasePlanPorts,
  pull: NativePullRequestEvidence,
): Promise<BlockerInput | null> {
  if (pull.landingKind === "rebase") return verifyRebaseChain(pull);
  if (
    pull.originalCommits.every((commit) => commit.corroboration.kind === "local-git") &&
    pull.base.repository === pull.head.repository
  ) {
    const range = await ports.git.readCommitRange(pull.base.sha, pull.head.sha);
    if (range === null) return membershipBlocked("GIT_UNAVAILABLE");
    const expected = new Set(pull.originalCommits.map((commit) => commit.sha));
    if (
      new Set(range).size !== range.length ||
      range.length !== expected.size ||
      range.some((sha) => !expected.has(sha))
    )
      return membershipBlocked("ASSOCIATION_CONFLICT");
  }
  return null;
}

function isStackedLanding(
  previous: NativePullRequestEvidence | null,
  pull: NativePullRequestEvidence,
): boolean {
  return (
    previous !== null &&
    previous.head.ref === pull.base.ref &&
    previous.head.sha === pull.base.sha &&
    (pull.landingKind === "squash" || pull.landingKind === "stacked-squash")
  );
}

interface Membership {
  readonly changes: readonly ReleasePlanChange[];
  readonly requiredActions: readonly { readonly pullRequest: number; readonly action: string }[];
  readonly blockers: readonly BlockerInput[];
}

function rejected(code: ReleasePlanBlockerCode): Membership {
  return { changes: [], requiredActions: [], blockers: [membershipBlocked(code)] };
}
type Pull = NativePullRequestEvidence;
interface LandingContext {
  readonly ports: ReleasePlanPorts;
  readonly evidence: ReleasePlanEvidence;
  readonly baseline: Baseline;
  readonly range: readonly string[];
  readonly format: GitObjectFormat;
  readonly commits: ReadonlyMap<string, ReleaseGitCommit>;
}

interface Progress {
  previousPR: Pull | null;
  previousSha: string;
  mainAnchor: string;
  readonly changes: ReleasePlanChange[];
  readonly originalOwners: Set<string>;
  readonly frozen: Map<string, NonNullable<ReleasePlanEvidence["normalizations"]>[number]>;
}

function orderPulls(evidence: ReleasePlanEvidence, range: readonly string[]): Pull[] | Membership {
  const relevantPulls = evidence.pullRequests.filter((pull) =>
    pull.landings.some((landing) => range.includes(landing)),
  );
  const owners = new Map<string, (typeof evidence.pullRequests)[number]>();
  for (const pull of relevantPulls) {
    for (const landing of pull.landings) {
      if (owners.has(landing)) return rejected("ASSOCIATION_AMBIGUOUS");
      owners.set(landing, pull);
    }
  }
  if (range.some((sha) => !owners.has(sha))) return rejected("ASSOCIATION_MISSING");

  const ordered = [...relevantPulls].toSorted((left, right) => {
    const leftIndex = range.indexOf(left.landings[0] ?? "");
    const rightIndex = range.indexOf(right.landings[0] ?? "");
    if (leftIndex === -1 || rightIndex === -1) return left.number - right.number;
    return leftIndex - rightIndex;
  });

  return ordered;
}

async function collectPull(
  context: LandingContext,
  progress: Progress,
  pull: Pull,
): Promise<Membership | null> {
  const invalid = await checkBase(context, progress, pull);
  if (invalid) return invalid;
  const { ports, format } = context;
  // The claimed base only needs to be an ancestor of the previous landing, so it
  // can predate released history. Original commits already reachable from that
  // pre-landing history are released work and cannot be re-attributed to this PR.
  const preLandingSha = progress.previousSha;
  const invalidLanding = checkLandings(context, progress, pull);
  if (invalidLanding) return invalidLanding;
  const originalBlocker = await verifyOriginalCommits(ports, pull, format);
  if (originalBlocker !== null)
    return { changes: [], requiredActions: [], blockers: [originalBlocker] };

  // Captured originals may not exist locally. Their verified graph ends at
  // the stack's main base, so only later main history can overlap that graph.
  const { mainAnchor } = progress;
  const hasCaptured = pull.originalCommits.some(
    (commit) => commit.corroboration.kind === "captured",
  );
  const priorCommits = new Set<string>();
  if (hasCaptured && mainAnchor !== preLandingSha) {
    const prior = await ports.git.readCommitRange(mainAnchor, preLandingSha);
    if (prior === null || !prior.includes(preLandingSha) || mixesObjectFormats(prior, format))
      return rejected("GIT_UNAVAILABLE");
    for (const sha of prior) priorCommits.add(sha);
  }

  return collectSubjects(context, progress, pull, preLandingSha, priorCommits);
}

async function collectSubjects(
  context: LandingContext,
  progress: Progress,
  pull: Pull,
  preLandingSha: string,
  priorCommits: ReadonlySet<string>,
): Promise<Membership | null> {
  const { ports } = context;
  const { changes, originalOwners } = progress;
  const count = changes.length;
  for (const commit of pull.originalCommits) {
    if (originalOwners.has(commit.sha)) return rejected("ASSOCIATION_AMBIGUOUS");

    originalOwners.add(commit.sha);
    const alreadyLanded =
      commit.corroboration.kind === "captured"
        ? priorCommits.has(commit.sha)
        : await ports.git.isAncestor(commit.sha, preLandingSha);
    if (alreadyLanded) return rejected("ASSOCIATION_CONFLICT");
    if (commit.parents.length > 1) continue;
    const failure = classifyOriginal(context, progress, changes, pull, commit);
    if (failure) return failure;
  }
  if (changes.length === count) return rejected("MISSING_ORIGINAL_EVIDENCE");

  return null;
}

function conflictsWithOriginal(
  { evidence, format }: LandingContext,
  normalization: NonNullable<ReleasePlanEvidence["normalizations"]>[number],
  commit: Pull["originalCommits"][number],
) {
  return (
    normalization.provider !== evidence.provider ||
    normalization.repository !== evidence.repository ||
    normalization.original !== commit.subject ||
    normalization.objectFormat !== format
  );
}
function classifyOriginal(
  context: LandingContext,
  progress: Progress,
  changes: ReleasePlanChange[],
  pull: Pull,
  commit: Pull["originalCommits"][number],
): Membership | null {
  const { frozen } = progress;
  if (isReleaseWrapper(commit.subject)) return rejected("RELEASE_WRAPPER_IN_RANGE");
  const normalization = frozen.get(commit.sha);
  if (normalization && conflictsWithOriginal(context, normalization, commit))
    return rejected("EVIDENCE_INVALID");
  frozen.delete(commit.sha);
  const subject = normalization ? renderSubject(normalization) : commit.subject;
  const parsed = parseConventionalSubject(subject);
  if (parsed === null)
    return {
      changes: [],
      requiredActions: [],
      blockers: [
        membershipBlocked("CLASSIFICATION_UNKNOWN", {
          commitSha: commit.sha,
          subject: commit.subject,
          normalizationRequired: true,
        }),
      ],
    };
  if (!isValidAuthor(commit.author)) return rejected("ATTRIBUTION_INVALID");

  changes.push({
    pullRequest: pull.number,
    commitSha: commit.sha,
    subject,
    ...(normalization ? { normalization } : {}),
    author: commit.author,
    section: parsed.section,
    breaking: parsed.breaking,
    bump: parsed.bump,
  });
  return null;
}

async function checkBase(
  context: LandingContext,
  progress: Progress,
  pull: Pull,
): Promise<Membership | null> {
  const { ports, evidence } = context;
  const { previousPR, previousSha } = progress;
  if (pull.base.repository !== evidence.repository) return rejected("ASSOCIATION_CONFLICT");
  const stackedRelationship = isStackedLanding(previousPR, pull);
  if (pull.landingKind === "stacked-squash" && previousPR !== null && !stackedRelationship)
    return rejected("ASSOCIATION_CONFLICT");
  if (!stackedRelationship) {
    progress.mainAnchor = pull.base.sha;
    if (pull.base.ref !== evidence.releaseBranch) return rejected("ASSOCIATION_CONFLICT");
    if (!(await ports.git.isAncestor(pull.base.sha, previousSha)))
      return rejected("ASSOCIATION_CONFLICT");
  }

  const expectedLandings = pull.landingKind === "rebase" ? pull.originalCommits.length : 1;
  if (pull.landings.length !== expectedLandings) return rejected("ASSOCIATION_CONFLICT");

  return null;
}

function checkLandings(context: LandingContext, progress: Progress, pull: Pull): Membership | null {
  for (const [index, landing] of pull.landings.entries()) {
    const { range, baseline, commits } = context;
    const { previousSha } = progress;
    const rangeIndex = range.indexOf(landing);
    if (
      rangeIndex < 0 ||
      (rangeIndex === 0 ? baseline.commitSha : range[rangeIndex - 1]) !== previousSha
    )
      return rejected("ASSOCIATION_CONFLICT");
    const commit = commits.get(landing);
    if (commit === undefined) return rejected("GIT_UNAVAILABLE");
    const invalid = checkLandingTree(pull, index, commit, previousSha);
    if (invalid) return invalid;
    progress.previousSha = landing;
  }

  return null;
}

function checkMergeTree(
  pull: Pull,
  commit: ReleaseGitCommit,
  previousSha: string,
): Membership | null {
  if (!sameOidList(commit.parents, [previousSha, pull.head.sha]) || commit.tree !== pull.head.tree)
    return rejected("ASSOCIATION_CONFLICT");
  return null;
}

function checkLandingTree(
  pull: Pull,
  index: number,
  commit: ReleaseGitCommit,
  previousSha: string,
): Membership | null {
  if (pull.landingKind === "merge") return checkMergeTree(pull, commit, previousSha);
  if (
    commit.parents.length !== 1 ||
    commit.parents[0] !== previousSha ||
    (pull.landingKind === "rebase" && commit.tree !== pull.originalCommits[index]?.tree) ||
    (index === pull.landings.length - 1 && commit.tree !== pull.head.tree)
  )
    return rejected("ASSOCIATION_CONFLICT");

  return null;
}

function initialProgress({ baseline, evidence }: LandingContext): Progress {
  return {
    previousPR: null,
    previousSha: baseline.commitSha,
    mainAnchor: baseline.commitSha,
    changes: [],
    originalOwners: new Set<string>(),
    frozen: new Map(evidence.normalizations?.map((r) => [r.sha, r])),
  };
}
async function collectMembership(
  ports: ReleasePlanPorts,
  evidence: ReleasePlanEvidence,
  baseline: Baseline,
  range: readonly string[],
  format: GitObjectFormat,
): Promise<Membership> {
  const commits = new Map<string, ReleaseGitCommit>();
  for (const sha of range) {
    const commit = await ports.git.readCommit(sha);
    if (commit === null || commit.sha !== sha || gitObjectFormat(commit.sha) !== format)
      return rejected("GIT_UNAVAILABLE");
    commits.set(sha, commit);
  }

  const ordered = orderPulls(evidence, range);
  if (!Array.isArray(ordered)) return ordered;
  const context = { ports, evidence, baseline, range, format, commits };
  const progress = initialProgress(context);
  for (const pull of ordered) {
    const failure = await collectPull(context, progress, pull);
    if (failure) return failure;
    progress.previousPR = pull;
  }
  if (progress.frozen.size > 0) return rejected("EVIDENCE_INVALID");
  if (progress.previousSha !== range.at(-1)) return rejected("ASSOCIATION_CONFLICT");
  const { changes } = progress;
  const sorted = changes.toSorted((left, right) => {
    if (left.pullRequest !== right.pullRequest) return left.pullRequest - right.pullRequest;
    if (left.commitSha === right.commitSha) return 0;
    return left.commitSha < right.commitSha ? -1 : 1;
  });
  const requiredActions = evidence.pullRequests
    .filter(
      (pull) =>
        pull.requiredAction !== null && sorted.some((change) => change.pullRequest === pull.number),
    )
    .map((pull) => ({ pullRequest: pull.number, action: pull.requiredAction ?? "" }))
    .toSorted((left, right) => left.pullRequest - right.pullRequest);
  return { changes: sorted, requiredActions, blockers: [] };
}

function finish(facts: PlanFacts, outcome: PlanOutcome): ReleasePlanResult {
  const canonical = {
    schema: 1,
    command: "plan",
    mode: "read-only",
    repository: facts.repository,
    provider: facts.provider,
    releaseBranch: "main",
    producer: facts.producer,
    source: facts.source,
    date: facts.date,
    objectFormat: facts.objectFormat,
    baseline: facts.baseline,
    range: facts.range,
    evidence: normalizeEvidence(facts.evidence),
    config: facts.config,
    historicalChangelog: facts.historicalChangelog,
    outcome,
  };
  const digest = `sha256:${createHash("sha256").update(canonicalJson(canonical)).digest("hex")}`;
  const base = {
    schemaVersion: 1 as const,
    command: "plan" as const,
    mode: "read-only" as const,
    repository: facts.repository,
    provider: facts.provider,
    releaseBranch: "main" as const,
    producer: facts.producer,
    source: facts.source,
    date: facts.date,
    objectFormat: facts.objectFormat,
    baseline: facts.baseline,
    range: facts.range,
  };
  switch (outcome.status) {
    case "planned":
      return { ...base, ...outcome, digest };
    case "blocked":
      return { ...base, ...outcome, digest };
    default:
      return { ...base, ...outcome, digest };
  }
}

function blockedFacts(
  ports: ReleasePlanPorts,
  code: ReleasePlanBlockerCode,
  overrides: Partial<PlanFacts> = {},
): ReleasePlanResult {
  return finish(
    {
      repository: ports.repository,
      provider: ports.provider,
      producer: "",
      source: "",
      date: "",
      objectFormat: null,
      baseline: null,
      range: [],
      evidence: null,
      config: null,
      historicalChangelog: null,
      ...overrides,
    },
    {
      status: "blocked",
      version: null,
      title: null,
      notes: null,
      changelog: null,
      changes: [],
      blockers: blockersFor([code]),
    },
  );
}

export async function planRelease(ports: ReleasePlanPorts): Promise<ReleasePlanResult> {
  let evidence: ReleasePlanEvidence | null = null;
  try {
    evidence = parseReleasePlanEvidence(await ports.readEvidence());
  } catch (error) {
    if (error instanceof ReleaseEvidenceCollectionError) return blockedFacts(ports, error.code);
    return blockedFacts(ports, "EVIDENCE_INVALID");
  }
  const effectivePorts =
    ports.liveEvidence === true || ports.providerSelected === true
      ? ports
      : { ...ports, provider: evidence.provider };
  try {
    return await planFromEvidence(effectivePorts, evidence);
  } catch (error) {
    if (!(error instanceof ReleaseGitReadError)) throw error;
    return blockedFacts(effectivePorts, "GIT_UNAVAILABLE", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      evidence,
    });
  }
}

function failedPlan(facts: PlanFacts, blockers: readonly BlockerInputValue[]): ReleasePlanResult {
  return finish(facts, {
    status: "blocked",
    version: null,
    title: null,
    notes: null,
    changelog: null,
    changes: [],
    blockers: blockersFor(blockers),
  });
}

function observation(evidence: ReleasePlanEvidence) {
  return { producer: evidence.producer, source: evidence.source, date: evidence.date, evidence };
}

async function planFromEvidence(
  ports: ReleasePlanPorts,
  evidence: ReleasePlanEvidence,
): Promise<ReleasePlanResult> {
  const observed = observation(evidence);
  if (evidence.repository !== ports.repository || evidence.provider !== ports.provider)
    return blockedFacts(ports, "REPOSITORY_MISMATCH", observed);

  const origin = await ports.git.readOriginRepository(ports.provider);
  if (origin !== evidence.repository) return blockedFacts(ports, "REPOSITORY_MISMATCH", observed);

  const snapshot = await ports.git.readSnapshot();
  if (!snapshot.ok) return blockedFacts(ports, "GIT_UNAVAILABLE", observed);
  if (snapshot.headSha !== evidence.source || snapshot.branch !== evidence.releaseBranch)
    return blockedFacts(ports, "SNAPSHOT_MISMATCH", {
      ...observed,
      objectFormat: snapshot.objectFormat,
    });
  if (mixesObjectFormats(evidenceOids({ ...evidence, pullRequests: [] }), snapshot.objectFormat))
    return blockedFacts(ports, "OBJECT_FORMAT_MISMATCH", {
      ...observed,
      objectFormat: snapshot.objectFormat,
    });
  return planSnapshot(ports, evidence, snapshot);
}

async function planSnapshot(
  ports: ReleasePlanPorts,
  evidence: ReleasePlanEvidence,
  snapshot: Extract<ReleaseGitSnapshot, { ok: true }>,
): Promise<ReleasePlanResult> {
  const observed = observation(evidence);
  let config: ReturnType<typeof parseReleaseConfig> | null = null;
  try {
    const rawConfig = await ports.git.readTrackedFile(evidence.source, releaseConfigPath);
    config = parseReleaseConfig(rawConfig);
  } catch (error) {
    if (error instanceof ReleaseGitReadError) throw error;
    return blockedFacts(ports, "CONFIG_INVALID", {
      ...observed,
      objectFormat: snapshot.objectFormat,
    });
  }

  let historicalChangelog: string | null = null;
  try {
    historicalChangelog = await ports.git.readTrackedFile(evidence.source, changelogPath);
  } catch (error) {
    if (error instanceof ReleaseGitReadError) throw error;
    return blockedFacts(ports, "EVIDENCE_INVALID", {
      ...observed,
      objectFormat: snapshot.objectFormat,
      config,
    });
  }

  const resolution = await resolveReleaseRange(
    { git: ports.git, source: evidence.source, tags: snapshot.tags, format: snapshot.objectFormat },
    config,
    evidence.publishedReleases,
  );
  const applicable = applicableEvidence(evidence, resolution.range);
  if (mixesObjectFormats(evidenceOids(applicable), snapshot.objectFormat))
    return blockedFacts(ports, "OBJECT_FORMAT_MISMATCH", {
      ...observed,
      objectFormat: snapshot.objectFormat,
    });
  const facts = {
    repository: ports.repository,
    provider: ports.provider,
    producer: evidence.producer,
    source: evidence.source,
    date: evidence.date,
    objectFormat: snapshot.objectFormat,
    baseline: resolution.baseline,
    range: resolution.range,
    evidence: resolution.blockers.length > 0 ? evidence : applicable,
    config,
    historicalChangelog,
  };
  return decidePlan(ports, facts, resolution, applicable, snapshot.objectFormat);
}

async function decidePlan(
  ports: ReleasePlanPorts,
  facts: PlanFacts,
  resolution: ReleaseRangeResolution,
  applicable: ReleasePlanEvidence,
  format: GitObjectFormat,
): Promise<ReleasePlanResult> {
  const evidence = applicable;
  if (resolution.baseline === null || resolution.blockers.length > 0) {
    const blockers =
      resolution.blockers.length > 0 ? resolution.blockers : (["GIT_UNAVAILABLE"] as const);
    return failedPlan(facts, blockers);
  }
  const baseline = resolution.baseline;
  const range = resolution.range;
  if (range.length === 0) {
    if (evidence.normalizations) return failedPlan(facts, ["EVIDENCE_INVALID"]);
    if (baseline.commitSha !== evidence.source) return failedPlan(facts, ["GIT_UNAVAILABLE"]);
    return finish(facts, {
      status: "no-release",
      version: null,
      title: null,
      notes: null,
      changelog: null,
      changes: [],
      blockers: [],
    });
  }
  if (range.at(-1) !== evidence.source) return failedPlan(facts, ["ASSOCIATION_CONFLICT"]);

  const membership = await collectMembership(ports, applicable, baseline, range, format);
  if (membership.blockers.length > 0) return failedPlan(facts, membership.blockers);

  return renderPlan(facts, baseline, membership);
}

function renderPlan(
  facts: PlanFacts,
  baseline: Baseline,
  membership: Membership,
): ReleasePlanResult {
  const { historicalChangelog } = facts;
  const bump = membership.changes.reduce<0 | 1 | 2 | 3>(
    (highest, change) => (change.bump > highest ? change.bump : highest),
    0,
  );
  const parsed = baseline.version === null ? null : parseStableVersion(baseline.version);
  let targetMajor = facts.config?.targetMajor;
  if (targetMajor !== undefined) {
    const current = parsed?.[0] ?? 0n;
    if (BigInt(targetMajor) > current + 1n) return failedPlan(facts, ["TARGET_MAJOR_INVALID"]);
    if (BigInt(targetMajor) <= current) targetMajor = undefined;
  }
  const version = nextVersion(parsed, bump, targetMajor);
  if (version === null)
    return finish(facts, {
      status: "pending",
      version: null,
      title: null,
      notes: null,
      changelog: null,
      changes: membership.changes,
      blockers: [],
    });

  const title = `chore(release): v${version}`;
  const notes = renderReleaseNotes({
    repository: facts.repository,
    version,
    date: facts.date,
    changes: membership.changes,
    requiredActions: membership.requiredActions,
    provider: facts.provider,
  });
  const changelog = historicalChangelog === null ? notes : `${notes}\n${historicalChangelog}`;
  return finish(facts, {
    status: "planned",
    version,
    title,
    notes,
    changelog,
    changes: membership.changes,
    blockers: [],
  });
}
