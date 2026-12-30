import {
  baselineReport,
  missingBaseline,
  stableTags,
  unavailableBaseline,
} from "../../domain/doctor/baseline.ts";
import { gitObjectFormat, type GitObjectFormat } from "../../domain/git/object-id.ts";
import type { ReleaseSummary } from "../../domain/doctor/validation.ts";
import type { BaselineReport, BlockerCode } from "../../domain/doctor/model.ts";
import type { DoctorPorts, GitSnapshot } from "../../ports/doctor.ts";

export interface GitCollection {
  readonly snapshot: GitSnapshot | null;
  readonly branchCommit: string | null;
  readonly baseline: BaselineReport;
  readonly blockers: readonly BlockerCode[];
}

async function collectStartShaBaseline(
  ports: DoctorPorts,
  startSha: string,
  branchCommit: string | null,
  providerSupported: boolean,
  providerObjectFormat: string | null,
  localObjectFormat: GitObjectFormat | null,
): Promise<GitCollection> {
  const format = gitObjectFormat(startSha);
  const expectedFormat = providerObjectFormat === "sha256" ? "sha256" : "sha1";

  // Validate the starting OID against the provider metadata and the actual local
  // checkout format, so a native SHA-256 repository cannot accept a 40-character
  // (SHA-1 shaped) OID just because the provider metadata also says sha1.
  if (
    (format !== null && format !== expectedFormat) ||
    (format !== null && localObjectFormat !== null && format !== localObjectFormat)
  )
    return {
      snapshot: null,
      branchCommit,
      baseline: baselineReport("start-sha", startSha, startSha, false),
      blockers: ["BASELINE_OBJECT_FORMAT_MISMATCH"],
    };

  const reachable =
    providerSupported &&
    branchCommit !== null &&
    (await ports.git.isAncestor(startSha, branchCommit));

  return {
    snapshot: null,
    branchCommit,
    baseline: baselineReport("start-sha", startSha, startSha, reachable),
    blockers: reachable ? [] : ["BASELINE_UNREACHABLE"],
  };
}

async function collectStableTagBaseline(
  ports: DoctorPorts,
  snapshot: Extract<GitSnapshot, { ok: true }>,
  branchCommit: string | null,
  providerSupported: boolean,
  providerObjectFormat: string | null,
  releases: readonly ReleaseSummary[],
): Promise<GitCollection> {
  const stable = stableTags(snapshot.tags);
  const highest = stable[0];
  if (highest === undefined) {
    return {
      snapshot,
      branchCommit,
      baseline: missingBaseline(),
      blockers: ["BASELINE_MISSING"],
    };
  }

  const headSha = snapshot.headSha;
  const expectedFormat = providerObjectFormat === "sha256" ? "sha256" : "sha1";
  const headFormat = gitObjectFormat(headSha);
  if (headFormat !== null && headFormat !== expectedFormat)
    return {
      snapshot,
      branchCommit,
      baseline: baselineReport("stable-tag", highest.name, highest.commitSha, false),
      blockers: ["BASELINE_OBJECT_FORMAT_MISMATCH"],
    };

  const reachable = new Map<string, string>();
  if (providerSupported && branchCommit !== null) {
    for (const tag of stable) {
      const ancestor = await ports.git.isAncestor(tag.commitSha, branchCommit);
      if (ancestor) reachable.set(tag.name, tag.commitSha);
    }
  }

  const publishedStable = stableTags(
    releases
      .filter((release) => !release.draft && !release.prerelease)
      .map((release) => ({ name: release.tag, commitSha: release.targetOid })),
  );

  const conflicts: string[] = [];
  const publishedTargets = new Map<string, Set<string>>();
  for (const tag of publishedStable) {
    const targets = publishedTargets.get(tag.name) ?? new Set<string>();
    targets.add(tag.commitSha);
    publishedTargets.set(tag.name, targets);
  }
  if ([...publishedTargets.values()].some((targets) => targets.size > 1))
    conflicts.push("duplicate");

  const newestPublished = publishedStable[0];
  if (newestPublished !== undefined) {
    const local = stable.find((tag) => reachable.get(tag.name) === tag.commitSha);
    if (local !== undefined && local.commitSha !== newestPublished.commitSha)
      conflicts.push("published");
  }

  const reachableTags = stable.filter((tag) => reachable.get(tag.name) === tag.commitSha);
  if (reachableTags.length > 1) {
    let linear = true;
    for (let index = 1; index < reachableTags.length; index++) {
      const higher = reachableTags[index - 1];
      const lower = reachableTags[index];
      if (
        higher === undefined ||
        lower === undefined ||
        !(await ports.git.isAncestor(lower.commitSha, higher.commitSha))
      )
        linear = false;
    }

    if (!linear)
      return {
        snapshot,
        branchCommit,
        baseline: baselineReport("stable-tag", highest.name, highest.commitSha, false),
        blockers: ["BASELINE_AMBIGUOUS"],
      };
  }

  const selected = reachableTags[0];
  if (selected !== undefined) {
    const baseline = baselineReport("stable-tag", selected.name, selected.commitSha, true);
    return {
      snapshot,
      branchCommit,
      baseline,
      blockers: conflicts.length > 0 ? ["BASELINE_EVIDENCE_CONFLICT"] : [],
    };
  }

  if (conflicts.length > 0)
    return {
      snapshot,
      branchCommit,
      baseline: baselineReport("stable-tag", highest.name, highest.commitSha, false),
      blockers: ["BASELINE_EVIDENCE_CONFLICT"],
    };

  return {
    snapshot,
    branchCommit,
    baseline: baselineReport("stable-tag", highest.name, highest.commitSha, false),
    blockers: ["BASELINE_UNREACHABLE"],
  };
}

function snapshotObjectFormat(
  snapshot: Extract<GitSnapshot, { ok: true }>,
): GitObjectFormat | null {
  const fromHead = gitObjectFormat(snapshot.headSha);
  if (fromHead !== null) return fromHead;
  for (const tag of snapshot.tags) {
    const format = gitObjectFormat(tag.commitSha);
    if (format !== null) return format;
  }
  return null;
}

function isBootstrapFallback(result: GitCollection): boolean {
  const [only] = result.blockers;
  return (
    result.blockers.length === 1 && (only === "BASELINE_MISSING" || only === "BASELINE_UNREACHABLE")
  );
}

export async function collectGitBaseline(
  ports: DoctorPorts,
  snapshot: GitSnapshot,
  startSha: string | undefined,
  providerSupported: boolean,
  providerObjectFormat: string | null = null,
  releases: readonly ReleaseSummary[] = [],
): Promise<GitCollection> {
  if (!snapshot.ok) {
    return {
      snapshot,
      branchCommit: null,
      baseline: unavailableBaseline(),
      blockers: ["GIT_UNAVAILABLE"],
    };
  }

  const branchCommit = await ports.git.branchCommit("main");

  // A reachable stable tag is the primary baseline authority, matching V1's
  // boundary() which prefers an existing stable release. A configured startSha
  // is only a bootstrap fallback for checkouts with no reachable stable tag, so
  // it can never mask contradictory stable-tag or published evidence.
  const stableResult = await collectStableTagBaseline(
    ports,
    snapshot,
    branchCommit,
    providerSupported,
    providerObjectFormat,
    releases,
  );
  if (!isBootstrapFallback(stableResult)) return stableResult;
  if (startSha !== undefined)
    return collectStartShaBaseline(
      ports,
      startSha,
      branchCommit,
      providerSupported,
      providerObjectFormat,
      snapshotObjectFormat(snapshot),
    );
  return stableResult;
}
