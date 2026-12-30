import { createHash } from "node:crypto";

import { parseReleaseConfig } from "../domain/config/release-config.ts";
import { gitObjectFormat, type GitObjectFormat } from "../domain/git/object-id.ts";
import { parseReleasePlanEvidence } from "../domain/release-plan/evidence.ts";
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
  type ReleasePlanChange,
  type ReleasePlanEvidence,
  type ReleasePlanResult,
} from "../domain/release-plan/model.ts";
import type { ReleaseGitCommit, ReleaseGitTag, ReleasePlanPorts } from "../ports/release-plan.ts";

interface Baseline {
  readonly kind: "stable-tag" | "start-sha";
  readonly reference: string;
  readonly commitSha: string;
  readonly version: string | null;
}

interface PlanFacts {
  readonly repository: string;
  readonly provider: "source";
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

const stableTagName = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

function blockersFor(codes: readonly ReleasePlanBlockerCode[]): ReleasePlanBlocker[] {
  return [...new Set(codes)]
    .map(makeReleasePlanBlocker)
    .toSorted((left, right) => (left.code < right.code ? -1 : left.code > right.code ? 1 : 0));
}

function normalizeEvidence(evidence: ReleasePlanEvidence | null): unknown {
  if (evidence === null) return null;
  return {
    ...evidence,
    publishedReleases: [...evidence.publishedReleases].toSorted((left, right) => {
      if (left.tag !== right.tag) return left.tag < right.tag ? -1 : 1;
      if (left.targetOid !== right.targetOid) return left.targetOid < right.targetOid ? -1 : 1;
      return Number(left.draft) - Number(right.draft);
    }),
    pullRequests: [...evidence.pullRequests]
      .toSorted((left, right) => left.number - right.number)
      .map((pull) => ({
        ...pull,
        originalCommits: [...pull.originalCommits].toSorted((left, right) =>
          left.sha < right.sha ? -1 : left.sha > right.sha ? 1 : 0,
        ),
      })),
  };
}

function evidenceOids(evidence: ReleasePlanEvidence): string[] {
  const oids: string[] = [evidence.source];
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
  ports: ReleasePlanPorts,
  source: string,
  tags: readonly ReleaseGitTag[],
  config: ReturnType<typeof parseReleaseConfig>,
  evidence: ReleasePlanEvidence,
  format: GitObjectFormat,
): Promise<{ baseline: Baseline | null; blockers: readonly ReleasePlanBlockerCode[] }> {
  const stable = stableTags(tags, format);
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

  let selected: (typeof stable)[number] | null = null;
  let sawUnreachable = false;
  for (const tag of stable) {
    if (await ports.git.isAncestor(tag.commitSha, source)) {
      selected = tag;
      break;
    }
    sawUnreachable = true;
  }
  if (selected === null) return { baseline: null, blockers: ["BASELINE_UNREACHABLE"] };
  if (sawUnreachable) return { baseline: null, blockers: ["BASELINE_AMBIGUOUS"] };

  const published = new Map<string, Set<string>>();
  let highestPublished: readonly [bigint, bigint, bigint] | null = null;
  for (const release of evidence.publishedReleases) {
    if (release.draft || release.prerelease) continue;
    const match = stableTagName.exec(release.tag);
    if (!match?.[1] || !match[2] || !match[3]) continue;
    const version = `${match[1]}.${match[2]}.${match[3]}`;
    const parsed = parseStableVersion(version);
    if (parsed === null) continue;
    const targets = published.get(release.tag) ?? new Set<string>();
    targets.add(release.targetOid);
    published.set(release.tag, targets);
    if (highestPublished === null || compareVersions(parsed, highestPublished) > 0)
      highestPublished = parsed;
  }
  if ([...published.values()].some((targets) => targets.size > 1))
    return { baseline: null, blockers: ["BASELINE_EVIDENCE_CONFLICT"] };
  const publishedTarget = published.get(selected.name);
  if (publishedTarget !== undefined && !publishedTarget.has(selected.commitSha))
    return { baseline: null, blockers: ["BASELINE_EVIDENCE_CONFLICT"] };
  const selectedVersion = parseStableVersion(selected.version);
  if (
    highestPublished !== null &&
    selectedVersion !== null &&
    compareVersions(highestPublished, selectedVersion) > 0
  )
    return { baseline: null, blockers: ["BASELINE_EVIDENCE_CONFLICT"] };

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

function membershipBlocked(code: ReleasePlanBlockerCode): {
  readonly changes: readonly ReleasePlanChange[];
  readonly requiredActions: readonly { readonly pullRequest: number; readonly action: string }[];
  readonly blockers: readonly ReleasePlanBlockerCode[];
} {
  return { changes: [], requiredActions: [], blockers: [code] };
}

async function collectMembership(
  ports: ReleasePlanPorts,
  evidence: ReleasePlanEvidence,
  baseline: Baseline,
  range: readonly string[],
  format: GitObjectFormat,
): Promise<{
  changes: readonly ReleasePlanChange[];
  requiredActions: readonly { pullRequest: number; action: string }[];
  blockers: readonly ReleasePlanBlockerCode[];
}> {
  const commits = new Map<string, ReleaseGitCommit>();
  for (const sha of range) {
    const commit = await ports.git.readCommit(sha);
    if (commit === null || commit.sha !== sha || gitObjectFormat(commit.sha) !== format)
      return membershipBlocked("GIT_UNAVAILABLE");
    commits.set(sha, commit);
  }

  const owners = new Map<string, (typeof evidence.pullRequests)[number]>();
  for (const pull of evidence.pullRequests) {
    for (const landing of pull.landings) {
      if (owners.has(landing)) return membershipBlocked("ASSOCIATION_AMBIGUOUS");
      owners.set(landing, pull);
    }
  }
  if (range.some((sha) => !owners.has(sha))) return membershipBlocked("ASSOCIATION_MISSING");

  const ordered = [...evidence.pullRequests].toSorted((left, right) => {
    const leftIndex = range.indexOf(left.landings[0] ?? "");
    const rightIndex = range.indexOf(right.landings[0] ?? "");
    if (leftIndex === -1 || rightIndex === -1) return left.number - right.number;
    return leftIndex - rightIndex;
  });

  const changes: ReleasePlanChange[] = [];
  const originalOwners = new Map<string, number>();
  let previousPR: (typeof ordered)[number] | null = null;
  let previousSha = baseline.commitSha;

  for (const pull of ordered) {
    if (pull.base.repository !== evidence.repository)
      return membershipBlocked("ASSOCIATION_CONFLICT");
    if (pull.landingKind === "stacked-squash") {
      if (previousPR === null) {
        if (pull.base.ref !== evidence.releaseBranch)
          return membershipBlocked("ASSOCIATION_CONFLICT");
      } else if (previousPR.head.ref !== pull.base.ref || previousPR.head.sha !== pull.base.sha)
        return membershipBlocked("ASSOCIATION_CONFLICT");
    } else if (pull.base.ref !== evidence.releaseBranch)
      return membershipBlocked("ASSOCIATION_CONFLICT");

    for (const [index, landing] of pull.landings.entries()) {
      const rangeIndex = range.indexOf(landing);
      if (rangeIndex === -1) return membershipBlocked("ASSOCIATION_CONFLICT");
      if (rangeIndex === 0) {
        if (previousSha !== baseline.commitSha) return membershipBlocked("ASSOCIATION_CONFLICT");
      } else if (range[rangeIndex - 1] !== previousSha)
        return membershipBlocked("ASSOCIATION_CONFLICT");
      const commit = commits.get(landing);
      if (commit === undefined) return membershipBlocked("GIT_UNAVAILABLE");
      if (pull.landingKind === "merge") {
        if (
          pull.landings.length !== 1 ||
          commit.parents.length !== 2 ||
          commit.parents[0] !== previousSha ||
          commit.parents[1] !== pull.head.sha ||
          commit.tree !== pull.head.tree
        )
          return membershipBlocked("ASSOCIATION_CONFLICT");
      } else if (
        commit.parents.length !== 1 ||
        commit.parents[0] !== previousSha ||
        (index === pull.landings.length - 1 && commit.tree !== pull.head.tree)
      )
        return membershipBlocked("ASSOCIATION_CONFLICT");
      previousSha = landing;
    }

    const seen = new Set<string>();
    let ordinary = 0;
    for (const commit of pull.originalCommits) {
      if (seen.has(commit.sha) || originalOwners.has(commit.sha))
        return membershipBlocked("ASSOCIATION_AMBIGUOUS");
      seen.add(commit.sha);
      originalOwners.set(commit.sha, pull.number);
      if (commit.parents.length > 1) continue;
      if (isReleaseWrapper(commit.subject)) return membershipBlocked("RELEASE_WRAPPER_IN_RANGE");
      const parsed = parseConventionalSubject(commit.subject);
      if (parsed === null) return membershipBlocked("CLASSIFICATION_UNKNOWN");
      if (!isValidAuthor(commit.author)) return membershipBlocked("ATTRIBUTION_INVALID");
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
    if (ordinary === 0) return membershipBlocked("MISSING_ORIGINAL_EVIDENCE");
    previousPR = pull;
  }

  if (previousSha !== range.at(-1)) return membershipBlocked("ASSOCIATION_CONFLICT");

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
  } catch {
    return blockedFacts(ports, "EVIDENCE_INVALID");
  }
  if (evidence.repository !== ports.repository || evidence.provider !== ports.provider)
    return blockedFacts(ports, "REPOSITORY_MISMATCH", {
      source: evidence.source,
      date: evidence.date,
      evidence,
    });

  let config: ReturnType<typeof parseReleaseConfig> | null = null;
  try {
    config = parseReleaseConfig(await ports.readConfig());
  } catch {
    return blockedFacts(ports, "CONFIG_INVALID", {
      source: evidence.source,
      date: evidence.date,
      evidence,
    });
  }

  const snapshot = await ports.git.readSnapshot();
  if (!snapshot.ok)
    return blockedFacts(ports, "GIT_UNAVAILABLE", {
      source: evidence.source,
      date: evidence.date,
      evidence,
      config,
    });
  if (snapshot.headSha !== evidence.source || snapshot.branch !== evidence.releaseBranch)
    return blockedFacts(ports, "SNAPSHOT_MISMATCH", {
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
      config,
    });
  if (mixesObjectFormats(evidenceOids(evidence), snapshot.objectFormat))
    return blockedFacts(ports, "OBJECT_FORMAT_MISMATCH", {
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
      config,
    });

  let historicalChangelog: string | null = null;
  try {
    historicalChangelog = await ports.readChangelog();
  } catch {
    return blockedFacts(ports, "EVIDENCE_INVALID", {
      source: evidence.source,
      date: evidence.date,
      objectFormat: snapshot.objectFormat,
      evidence,
      config,
    });
  }

  const baselineResolution = await resolveBaseline(
    ports,
    evidence.source,
    snapshot.tags,
    config,
    evidence,
    snapshot.objectFormat,
  );
  if (baselineResolution.baseline === null)
    return finish(
      {
        repository: ports.repository,
        provider: ports.provider,
        source: evidence.source,
        date: evidence.date,
        objectFormat: snapshot.objectFormat,
        baseline: null,
        range: [],
        evidence,
        config,
        historicalChangelog,
      },
      {
        status: "blocked",
        version: null,
        title: null,
        notes: null,
        changelog: null,
        changes: [],
        blockers: blockersFor(baselineResolution.blockers),
      },
    );
  const baseline = baselineResolution.baseline;

  const range = await ports.git.readFirstParentRange(baseline.commitSha, evidence.source);
  const facts = {
    repository: ports.repository,
    provider: ports.provider,
    source: evidence.source,
    date: evidence.date,
    objectFormat: snapshot.objectFormat,
    baseline,
    range: range ?? [],
    evidence,
    config,
    historicalChangelog,
  };
  if (
    range === null ||
    mixesObjectFormats(range, snapshot.objectFormat) ||
    new Set(range).size !== range.length
  )
    return finish(facts, {
      status: "blocked",
      version: null,
      title: null,
      notes: null,
      changelog: null,
      changes: [],
      blockers: blockersFor(["GIT_UNAVAILABLE"]),
    });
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
    evidence,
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
