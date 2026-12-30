import type { BaselineReport } from "./model.ts";

export interface StableTag {
  readonly name: string;
  readonly commitSha: string;
  readonly version: readonly [bigint, bigint, bigint];
}

const stableTagPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

export function parseStableTag(name: string): readonly [bigint, bigint, bigint] | null {
  const match = stableTagPattern.exec(name);
  if (!match?.[1] || match[2] === undefined || match[3] === undefined) return null;
  return [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])];
}

function compareVersion(
  left: readonly [bigint, bigint, bigint],
  right: readonly [bigint, bigint, bigint],
): number {
  for (const index of [0, 1, 2] as const) {
    const difference = left[index] - right[index];
    if (difference !== 0n) return difference > 0n ? 1 : -1;
  }
  return 0;
}

function compareTags(left: StableTag, right: StableTag): number {
  return compareVersion(right.version, left.version);
}

export function stableTags(
  tags: readonly { readonly name: string; readonly commitSha: string }[],
): StableTag[] {
  const stable: StableTag[] = [];
  for (const tag of tags) {
    const version = parseStableTag(tag.name);
    if (version !== null) stable.push({ name: tag.name, commitSha: tag.commitSha, version });
  }
  return stable.toSorted(compareTags);
}

export function unavailableBaseline(): BaselineReport {
  return {
    status: "unavailable",
    kind: null,
    reference: null,
    commitSha: null,
    reachable: false,
  };
}

export function missingBaseline(): BaselineReport {
  return {
    status: "missing",
    kind: null,
    reference: null,
    commitSha: null,
    reachable: false,
  };
}

export function baselineReport(
  kind: BaselineReport["kind"],
  reference: string,
  commitSha: string,
  reachable: boolean,
): BaselineReport {
  return {
    status: reachable ? "ok" : "unreachable",
    kind,
    reference,
    commitSha,
    reachable,
  };
}
