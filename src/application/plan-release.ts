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
  type ReleasePlanResult,
  type OriginalCommitEvidence,
  type PublishedReleaseEvidence,
} from "../domain/release-plan/model.ts";
import {
  ReleaseGitReadError,
  type ReleaseGitCommit,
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
  readonly provider: "source";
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

async function resolveBaseline(
  ports: Pick<ReleasePlanPorts, "git">,
  source: string,
  tags: readonly ReleaseGitTag[],
  config: ReturnType<typeof parseReleaseConfig>,
  evidence: Pick<ReleasePlanEvidence, "publishedReleases">,
  format: GitObjectFormat,
): Promise<{ baseline: Baseline | null; blockers: readonly ReleasePlanBlockerCode[] }> {
  const stable = stableTags(tags, format);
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
  if (stable.length === 0) {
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

  const reachable: typeof stable = [];
  for (const tag of stable) {
    if (await ports.git.isAncestor(tag.commitSha, source)) reachable.push(tag);
  }
  if (reachable.length === 0) return { baseline: null, blockers: ["BASELINE_UNREACHABLE"] };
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
  ports: Pick<ReleasePlanPorts, "git">,
  source: string,
  tags: readonly ReleaseGitTag[],
  config: ReturnType<typeof parseReleaseConfig>,
  publishedReleases: readonly PublishedReleaseEvidence[],
  format: GitObjectFormat,
): Promise<ReleaseRangeResolution> {
  const resolution = await resolveBaseline(
    ports,
    source,
    tags,
    config,
    { publishedReleases },
    format,
  );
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
  const expected = new Set(commits.keys());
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
    if (!expected.has(sha)) return membershipBlocked("ASSOCIATION_CONFLICT");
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

async function verifyOriginalCommits(
  ports: ReleasePlanPorts,
  pull: ReleasePlanEvidence["pullRequests"][number],
  format: GitObjectFormat,
): Promise<BlockerInput | null> {
  const head = pull.originalCommits.find((commit) => commit.sha === pull.head.sha);
  if (head === undefined || head.tree !== pull.head.tree)
    return membershipBlocked("ASSOCIATION_CONFLICT");

  let localCommitCount = 0;
  for (const commit of pull.originalCommits) {
    if (commit.corroboration.kind === "captured") {
      const captured = verifyCapturedCommitObject(commit, format);
      if (
        captured === null ||
        commit.corroboration.repository !== pull.head.repository ||
        captured.tree !== commit.tree ||
        captured.subject !== commit.subject ||
        captured.authorName !== commit.gitAuthor.name ||
        captured.authorEmail !== commit.gitAuthor.email ||
        !sameOidList(captured.parents, commit.parents)
      )
        return membershipBlocked("ASSOCIATION_CONFLICT");
      continue;
    }
    const git = await ports.git.readCommit(commit.sha);
    if (
      git === null ||
      gitObjectFormat(git.sha) !== format ||
      git.tree !== commit.tree ||
      git.subject !== commit.subject ||
      git.authorName !== commit.gitAuthor.name ||
      git.authorEmail !== commit.gitAuthor.email ||
      !sameOidList(git.parents, commit.parents)
    )
      return membershipBlocked("ASSOCIATION_CONFLICT");
    localCommitCount += 1;
  }

  const historyBlocker = verifyOriginalHistory(pull);
  if (historyBlocker !== null) return historyBlocker;

  if (pull.landingKind === "rebase") {
    let parent = pull.base.sha;
    for (const commit of pull.originalCommits) {
      if (commit.parents.length !== 1 || commit.parents[0] !== parent)
        return membershipBlocked("ASSOCIATION_CONFLICT");
      parent = commit.sha;
    }
    if (parent !== pull.head.sha) return membershipBlocked("ASSOCIATION_CONFLICT");
  } else if (
    localCommitCount === pull.originalCommits.length &&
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

async function collectMembership(
  ports: ReleasePlanPorts,
  evidence: ReleasePlanEvidence,
  baseline: Baseline,
  range: readonly string[],
  format: GitObjectFormat,
): Promise<{
  changes: readonly ReleasePlanChange[];
  requiredActions: readonly { readonly pullRequest: number; readonly action: string }[];
  blockers: readonly BlockerInput[];
}> {
  const commits = new Map<string, ReleaseGitCommit>();
  for (const sha of range) {
    const commit = await ports.git.readCommit(sha);
    if (commit === null || commit.sha !== sha || gitObjectFormat(commit.sha) !== format)
      return { changes: [], requiredActions: [], blockers: [membershipBlocked("GIT_UNAVAILABLE")] };
    commits.set(sha, commit);
  }

  const relevantPulls = evidence.pullRequests.filter((pull) =>
    pull.landings.some((landing) => range.includes(landing)),
  );
  const owners = new Map<string, (typeof evidence.pullRequests)[number]>();
  for (const pull of relevantPulls) {
    for (const landing of pull.landings) {
      if (owners.has(landing))
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_AMBIGUOUS")],
        };
      owners.set(landing, pull);
    }
  }
  if (range.some((sha) => !owners.has(sha)))
    return {
      changes: [],
      requiredActions: [],
      blockers: [membershipBlocked("ASSOCIATION_MISSING")],
    };

  const ordered = [...relevantPulls].toSorted((left, right) => {
    const leftIndex = range.indexOf(left.landings[0] ?? "");
    const rightIndex = range.indexOf(right.landings[0] ?? "");
    if (leftIndex === -1 || rightIndex === -1) return left.number - right.number;
    return leftIndex - rightIndex;
  });

  const changes: ReleasePlanChange[] = [];
  const originalOwners = new Map<string, number>();
  let previousPR: (typeof ordered)[number] | null = null;
  let previousSha = baseline.commitSha;
  let mainAnchor = baseline.commitSha;

  for (const pull of ordered) {
    if (pull.base.repository !== evidence.repository)
      return {
        changes: [],
        requiredActions: [],
        blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
      };
    const stackedRelationship = isStackedLanding(previousPR, pull);
    if (pull.landingKind === "stacked-squash" && previousPR !== null && !stackedRelationship)
      return {
        changes: [],
        requiredActions: [],
        blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
      };
    if (!stackedRelationship) {
      mainAnchor = pull.base.sha;
      if (pull.base.ref !== evidence.releaseBranch)
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
        };
      if (!(await ports.git.isAncestor(pull.base.sha, previousSha)))
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
        };
    }

    if (pull.landingKind === "rebase") {
      if (pull.landings.length !== pull.originalCommits.length)
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
        };
    } else if (pull.landings.length !== 1)
      return {
        changes: [],
        requiredActions: [],
        blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
      };

    // The claimed base only needs to be an ancestor of the previous landing, so it
    // can predate released history. Original commits already reachable from that
    // pre-landing history are released work and cannot be re-attributed to this PR.
    const preLandingSha = previousSha;
    for (const [index, landing] of pull.landings.entries()) {
      const rangeIndex = range.indexOf(landing);
      if (rangeIndex === -1)
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
        };
      if (rangeIndex === 0) {
        if (previousSha !== baseline.commitSha)
          return {
            changes: [],
            requiredActions: [],
            blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
          };
      } else if (range[rangeIndex - 1] !== previousSha)
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
        };
      const commit = commits.get(landing);
      if (commit === undefined)
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("GIT_UNAVAILABLE")],
        };
      if (pull.landingKind === "merge") {
        if (
          commit.parents.length !== 2 ||
          commit.parents[0] !== previousSha ||
          commit.parents[1] !== pull.head.sha ||
          commit.tree !== pull.head.tree
        )
          return {
            changes: [],
            requiredActions: [],
            blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
          };
      } else if (
        commit.parents.length !== 1 ||
        commit.parents[0] !== previousSha ||
        (pull.landingKind === "rebase" && commit.tree !== pull.originalCommits[index]?.tree) ||
        (index === pull.landings.length - 1 && commit.tree !== pull.head.tree)
      )
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
        };
      previousSha = landing;
    }

    const originalBlocker = await verifyOriginalCommits(ports, pull, format);
    if (originalBlocker !== null)
      return { changes: [], requiredActions: [], blockers: [originalBlocker] };

    // Captured originals may not exist locally. Their verified graph ends at
    // the stack's main base, so only later main history can overlap that graph.
    const hasCaptured = pull.originalCommits.some(
      (commit) => commit.corroboration.kind === "captured",
    );
    const priorCommits = new Set<string>();
    if (hasCaptured && mainAnchor !== preLandingSha) {
      const prior = await ports.git.readCommitRange(mainAnchor, preLandingSha);
      if (prior === null || !prior.includes(preLandingSha) || mixesObjectFormats(prior, format))
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("GIT_UNAVAILABLE")],
        };
      for (const sha of prior) priorCommits.add(sha);
    }

    const seen = new Set<string>();
    let ordinary = 0;
    for (const commit of pull.originalCommits) {
      if (seen.has(commit.sha) || originalOwners.has(commit.sha))
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_AMBIGUOUS")],
        };
      seen.add(commit.sha);
      originalOwners.set(commit.sha, pull.number);
      const alreadyLanded =
        commit.corroboration.kind === "captured"
          ? priorCommits.has(commit.sha)
          : await ports.git.isAncestor(commit.sha, preLandingSha);
      if (alreadyLanded)
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
        };
      if (commit.parents.length > 1) continue;
      if (isReleaseWrapper(commit.subject))
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("RELEASE_WRAPPER_IN_RANGE")],
        };
      const parsed = parseConventionalSubject(commit.subject);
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
      if (!isValidAuthor(commit.author))
        return {
          changes: [],
          requiredActions: [],
          blockers: [membershipBlocked("ATTRIBUTION_INVALID")],
        };
      ordinary += 1;
      changes.push({
        pullRequest: pull.number,
        commitSha: commit.sha,
        subject: commit.subject,
        author: commit.author,
        section: parsed.section,
        breaking: parsed.breaking,
        bump: parsed.bump,
      });
    }
    if (ordinary === 0)
      return {
        changes: [],
        requiredActions: [],
        blockers: [membershipBlocked("MISSING_ORIGINAL_EVIDENCE")],
      };
    previousPR = pull;
  }

  if (previousSha !== range.at(-1))
    return {
      changes: [],
      requiredActions: [],
      blockers: [membershipBlocked("ASSOCIATION_CONFLICT")],
    };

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
  try {
    return await planFromEvidence(ports, evidence);
  } catch (error) {
    if (!(error instanceof ReleaseGitReadError)) throw error;
    return blockedFacts(ports, "GIT_UNAVAILABLE", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      evidence,
    });
  }
}

async function planFromEvidence(
  ports: ReleasePlanPorts,
  evidence: ReleasePlanEvidence,
): Promise<ReleasePlanResult> {
  if (evidence.repository !== ports.repository || evidence.provider !== ports.provider)
    return blockedFacts(ports, "REPOSITORY_MISMATCH", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      evidence,
    });

  const origin = await ports.git.readOriginRepository();
  if (origin !== evidence.repository)
    return blockedFacts(ports, "REPOSITORY_MISMATCH", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      evidence,
    });

  const snapshot = await ports.git.readSnapshot();
  if (!snapshot.ok)
    return blockedFacts(ports, "GIT_UNAVAILABLE", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      evidence,
    });
  if (snapshot.headSha !== evidence.source || snapshot.branch !== evidence.releaseBranch)
    return blockedFacts(ports, "SNAPSHOT_MISMATCH", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
    });
  if (mixesObjectFormats(evidenceOids({ ...evidence, pullRequests: [] }), snapshot.objectFormat))
    return blockedFacts(ports, "OBJECT_FORMAT_MISMATCH", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
    });
  let config: ReturnType<typeof parseReleaseConfig> | null = null;
  try {
    const rawConfig = await ports.git.readTrackedFile(evidence.source, releaseConfigPath);
    config = parseReleaseConfig(rawConfig);
  } catch (error) {
    if (error instanceof ReleaseGitReadError) throw error;
    return blockedFacts(ports, "CONFIG_INVALID", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
    });
  }

  let historicalChangelog: string | null = null;
  try {
    historicalChangelog = await ports.git.readTrackedFile(evidence.source, changelogPath);
  } catch (error) {
    if (error instanceof ReleaseGitReadError) throw error;
    return blockedFacts(ports, "EVIDENCE_INVALID", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
      config,
    });
  }

  const resolution = await resolveReleaseRange(
    { git: ports.git },
    evidence.source,
    snapshot.tags,
    config,
    evidence.publishedReleases,
    snapshot.objectFormat,
  );
  const applicable = applicableEvidence(evidence, resolution.range);
  if (mixesObjectFormats(evidenceOids(applicable), snapshot.objectFormat))
    return blockedFacts(ports, "OBJECT_FORMAT_MISMATCH", {
      producer: evidence.producer,
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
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
  if (resolution.baseline === null || resolution.blockers.length > 0) {
    const blockers =
      resolution.blockers.length > 0 ? resolution.blockers : (["GIT_UNAVAILABLE"] as const);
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
  const baseline = resolution.baseline;
  const range = resolution.range;
  if (range.length === 0) {
    if (baseline.commitSha !== evidence.source)
      return finish(facts, {
        status: "blocked",
        version: null,
        title: null,
        notes: null,
        changelog: null,
        changes: [],
        blockers: blockersFor(["GIT_UNAVAILABLE"]),
      });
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
  if (range.at(-1) !== evidence.source)
    return finish(facts, {
      status: "blocked",
      version: null,
      title: null,
      notes: null,
      changelog: null,
      changes: [],
      blockers: blockersFor(["ASSOCIATION_CONFLICT"]),
    });

  const membership = await collectMembership(
    ports,
    applicable,
    baseline,
    range,
    snapshot.objectFormat,
  );
  if (membership.blockers.length > 0)
    return finish(facts, {
      status: "blocked",
      version: null,
      title: null,
      notes: null,
      changelog: null,
      changes: [],
      blockers: blockersFor(membership.blockers),
    });

  const bump = membership.changes.reduce<0 | 1 | 2 | 3>(
    (highest, change) => (change.bump > highest ? change.bump : highest),
    0,
  );
  let targetMajor = config.targetMajor;
  if (targetMajor !== undefined) {
    const current =
      baseline.version === null ? 0n : (parseStableVersion(baseline.version)?.[0] ?? 0n);
    if (BigInt(targetMajor) > current + 1n)
      return finish(facts, {
        status: "blocked",
        version: null,
        title: null,
        notes: null,
        changelog: null,
        changes: [],
        blockers: blockersFor(["TARGET_MAJOR_INVALID"]),
      });
    if (BigInt(targetMajor) <= current) targetMajor = undefined;
  }
  const version = nextVersion(
    baseline.version === null ? null : parseStableVersion(baseline.version),
    bump,
    targetMajor,
  );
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
    repository: ports.repository,
    version,
    date: evidence.date,
    changes: membership.changes,
    requiredActions: membership.requiredActions,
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
