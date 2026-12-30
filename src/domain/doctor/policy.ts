import type { VersionDirectories } from "../versions/version-paths.ts";
import type {
  BlockerCode,
  BranchRuleReport,
  BranchWriteScopeReport,
  CiIdentityObservation,
  CiIdentityReport,
  DoctorBlocker,
  ManifestsReport,
  ProtectionReport,
  ProviderMetadataReport,
  ReleaseBranchReport,
  TagRuleReport,
} from "./model.ts";
import { makeBlocker } from "./model.ts";

export interface ProtectionEvaluation {
  readonly protection: ProtectionReport;
  readonly blockers: readonly BlockerCode[];
}

export interface CiEvaluation {
  readonly ciIdentity: CiIdentityReport;
  readonly blocker: BlockerCode | null;
}

export interface ManifestEvaluation {
  readonly manifests: ManifestsReport;
  readonly blocker: BlockerCode | null;
}

export function sortBlockers(blockers: readonly DoctorBlocker[]): DoctorBlocker[] {
  const unique = new Map<string, DoctorBlocker>();
  for (const blocker of blockers)
    unique.set(`${blocker.code}\0${blocker.area}\0${blocker.message}`, blocker);
  return [...unique.values()].toSorted((left, right) => {
    if (left.code !== right.code) return left.code < right.code ? -1 : 1;
    if (left.area !== right.area) return left.area < right.area ? -1 : 1;
    return left.message < right.message ? -1 : 1;
  });
}

export function blockersFor(codes: readonly (BlockerCode | null)[]): DoctorBlocker[] {
  return sortBlockers(codes.filter((code): code is BlockerCode => code !== null).map(makeBlocker));
}

export function evaluateReleaseBranch(
  metadata: (ProviderMetadataReport & { readonly branches: readonly string[] }) | null,
): { releaseBranch: ReleaseBranchReport; blockers: readonly BlockerCode[] } {
  const defaultBranch = metadata?.defaultBranch ?? null;
  const branchExists = metadata !== null && metadata.branches.includes("main");
  const blockers: BlockerCode[] = [];
  if (!branchExists) blockers.push("RELEASE_BRANCH_MISSING");
  else if (defaultBranch !== "main") blockers.push("RELEASE_BRANCH_NOT_DEFAULT");
  return {
    releaseBranch: {
      name: "main",
      defaultBranch,
      matchesDefault: defaultBranch === "main",
      exists: branchExists,
    },
    blockers,
  };
}

function branchProtectionBlockers(rule: BranchRuleReport | null): BlockerCode[] {
  if (rule === null) return ["MAIN_PROTECTION_MISSING"];
  const blockers: BlockerCode[] = [];
  if (!rule.requireUpToDate) blockers.push("MAIN_REQUIRE_UP_TO_DATE_MISSING");
  if (!rule.requireLinearHistory) blockers.push("MAIN_LINEAR_HISTORY_MISSING");
  return blockers;
}

function matchingBranchRule(
  defaultBranch: string | null,
  rules: readonly BranchRuleReport[] | null,
): BranchRuleReport | null {
  if (defaultBranch === null || rules === null) return null;
  return rules.find((rule) => rule.pattern === defaultBranch && rule.requirePull) ?? null;
}

function matchingTagRule(rules: readonly TagRuleReport[] | null): TagRuleReport | null {
  if (rules === null) return null;
  return rules.find((rule) => rule.pattern === "v*") ?? null;
}

export function evaluateProtection(
  defaultBranch: string | null,
  rules: readonly BranchRuleReport[] | null,
  tags: readonly TagRuleReport[] | null,
): ProtectionEvaluation {
  const branchRule = matchingBranchRule(defaultBranch, rules);
  const tagRule = matchingTagRule(tags);
  const blockers = [...branchProtectionBlockers(branchRule)];
  if (tagRule === null) blockers.push("TAG_PROTECTION_MISSING");
  return { protection: { branchRule, tagRule }, blockers };
}

export function evaluateWriteScope(metadata: ProviderMetadataReport | null): {
  branchWriteScope: BranchWriteScopeReport;
  blocker: BlockerCode | null;
} {
  const allowed = metadata !== null && metadata.viewerCanAdminister && !metadata.archived;
  return {
    branchWriteScope: {
      proposalBranch: "release/next",
      allowed,
      evidence: metadata === null ? "unavailable" : "provider-metadata",
    },
    blocker: allowed ? null : "BRANCH_WRITE_SCOPE_MISSING",
  };
}

export function evaluateCiIdentity(
  observation: CiIdentityObservation,
  repository: string,
): CiEvaluation {
  if (!observation.detected) {
    return {
      ciIdentity: { ...observation, verified: false },
      blocker: "CI_IDENTITY_MISSING",
    };
  }
  if (observation.repository !== repository) {
    return {
      ciIdentity: { ...observation, verified: false },
      blocker: "CI_IDENTITY_REPOSITORY_MISMATCH",
    };
  }
  const verified =
    observation.kind === "source" &&
    observation.actor !== null &&
    observation.actor.length > 0 &&
    observation.ref === "refs/heads/main" &&
    observation.trust === "protected" &&
    observation.credentialPresent;
  return {
    ciIdentity: { ...observation, verified },
    blocker: verified ? null : "CI_IDENTITY_UNVERIFIED",
  };
}

function requiredManifests(directories: VersionDirectories): string[] {
  const required: string[] = [];
  if (directories.node !== undefined) required.push(`${directories.node}/package.json`);
  if (directories.python !== undefined) required.push(`${directories.python}/pyproject.toml`);
  if (directories.cargo !== undefined) required.push(`${directories.cargo}/Cargo.toml`);
  return required;
}

export function evaluateManifests(
  files: readonly string[],
  directories: VersionDirectories,
): ManifestEvaluation {
  const sorted = [...new Set(files)].toSorted();
  const present = new Set(sorted);
  const missing =
    sorted.length === 0 || requiredManifests(directories).some((path) => !present.has(path));
  return {
    manifests: {
      status: missing ? "missing" : "ok",
      files: sorted,
      directories,
    },
    blocker: missing ? "MANIFESTS_MISSING" : null,
  };
}

export function parseTrust(value: string | undefined): CiIdentityObservation["trust"] {
  if (value === "protected" || value === "trusted") return value;
  return "unknown";
}
