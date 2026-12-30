import {
  baselineReport,
  missingBaseline,
  stableTags,
  unavailableBaseline,
} from "../../domain/doctor/baseline.ts";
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
): Promise<GitCollection> {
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
  if (providerSupported && branchCommit !== null) {
    for (const tag of stable) {
      if (await ports.git.isAncestor(tag.commitSha, branchCommit))
        return {
          snapshot,
          branchCommit,
          baseline: baselineReport("stable-tag", tag.name, tag.commitSha, true),
          blockers: [],
        };
    }
  }
  return {
    snapshot,
    branchCommit,
    baseline: baselineReport("stable-tag", highest.name, highest.commitSha, false),
    blockers: ["BASELINE_UNREACHABLE"],
  };
}

export async function collectGitBaseline(
  ports: DoctorPorts,
  startSha: string | undefined,
  providerSupported: boolean,
): Promise<GitCollection> {
  const snapshot = await ports.git.readSnapshot();
  if (!snapshot.ok) {
    return {
      snapshot,
      branchCommit: null,
      baseline: unavailableBaseline(),
      blockers: ["GIT_UNAVAILABLE"],
    };
  }
  const branchCommit = await ports.git.branchCommit("main");
  if (startSha !== undefined)
    return collectStartShaBaseline(ports, startSha, branchCommit, providerSupported);
  return collectStableTagBaseline(ports, snapshot, branchCommit, providerSupported);
}
