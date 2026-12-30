import { parseTOML } from "toml-eslint-parser";
import type { VersionDirectories } from "../versions/version-paths.ts";
import type {
  BlockerCode,
  BranchRuleReport,
  BranchWriteScopeReport,
  CiIdentityObservation,
  CiIdentityReport,
  DoctorBlocker,
  ManifestFile,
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

export interface WriteScopeMetadata extends ProviderMetadataReport {
  readonly branches: readonly string[];
}

export interface WriteScopeCorroboration {
  readonly repository: string;
  readonly headSha: string | null;
  readonly branches: readonly string[];
}

export function evaluateWriteScope(
  metadata: WriteScopeMetadata | null,
  ci: CiIdentityObservation,
  context: WriteScopeCorroboration,
): {
  branchWriteScope: BranchWriteScopeReport;
  blocker: BlockerCode | null;
} {
  const proposalBranch = "release/next";

  // Branch write permission is granted only when the CI identity is independently
  // corroborated: the actor and credential are present, the checkout and context
  // refs agree, and the CI revision matches the local Git HEAD. CI values are never
  // compared against themselves, and an unverifiable permission stays unknown.
  const actorPresent = ci.actor !== null && ci.actor.length > 0;
  const headCorroborated = context.headSha === null || ci.sourceRevision === context.headSha;

  const providerCorroborated =
    metadata !== null &&
    !metadata.archived &&
    metadata.viewerCanAdminister &&
    actorPresent &&
    context.branches.includes(proposalBranch);

  const ciCorroborated =
    ci.kind === "source" &&
    ci.detected &&
    ci.trust === "protected" &&
    ci.protectedInvocation &&
    ci.repository === context.repository &&
    ci.sourceRepository === context.repository &&
    actorPresent &&
    ci.jobId !== null &&
    ci.jobId.length > 0 &&
    ci.ref === "refs/heads/main" &&
    ci.sourceRef === "refs/heads/main" &&
    ci.event === "push" &&
    ci.credentialPresent &&
    ci.sourceRevision !== null &&
    /^[a-f0-9]{40}$/u.test(ci.sourceRevision) &&
    ci.contextRevision === ci.sourceRevision &&
    headCorroborated;

  const allowed = providerCorroborated && ciCorroborated;

  return {
    branchWriteScope: {
      proposalBranch,
      allowed,
      evidence: allowed ? "protected-ci" : metadata === null ? "unavailable" : "unknown",
    },
    blocker: allowed ? null : "BRANCH_WRITE_SCOPE_MISSING",
  };
}

export function evaluateCiIdentity(
  observation: CiIdentityObservation,
  repository: string,
  headSha: string | null,
): CiEvaluation {
  if (!observation.detected) {
    return {
      ciIdentity: { ...observation, verified: false },
      blocker: "CI_IDENTITY_MISSING",
    };
  }
  if (observation.repository !== repository || observation.sourceRepository !== repository) {
    return {
      ciIdentity: { ...observation, verified: false },
      blocker: "CI_IDENTITY_REPOSITORY_MISMATCH",
    };
  }
  // The CI-reported revision is only meaningful when it independently matches the
  // local checkout HEAD. The two CI revision env values originate from the same
  // value, so comparing them to each other is circular and proves nothing.
  const headCorroborated = headSha === null || observation.sourceRevision === headSha;
  const verified =
    observation.kind === "source" &&
    observation.detected &&
    observation.actor !== null &&
    observation.actor.length > 0 &&
    observation.jobId !== null &&
    observation.jobId.length > 0 &&
    observation.sourceRepository === repository &&
    observation.ref === "refs/heads/main" &&
    observation.sourceRef === "refs/heads/main" &&
    observation.event === "push" &&
    observation.sourceRevision !== null &&
    /^[a-f0-9]{40}$/u.test(observation.sourceRevision) &&
    observation.contextRevision === observation.sourceRevision &&
    observation.trust === "protected" &&
    observation.protectedInvocation &&
    observation.credentialPresent &&
    headCorroborated;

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

const supportedManifestNames = new Set(["package.json", "pyproject.toml", "Cargo.toml"]);

function manifestBasename(path: string): string {
  return path.split("/").at(-1) ?? "";
}

// A manifest is only accepted when its content parses in its own format. This keeps
// doctor from trusting a file that merely carries a supported name.
function manifestContentIsValid(path: string, content: string): boolean {
  const name = manifestBasename(path);
  if (name === "package.json") {
    try {
      JSON.parse(content);
      return true;
    } catch {
      return false;
    }
  }
  if (name === "pyproject.toml" || name === "Cargo.toml") {
    try {
      parseTOML(content);
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

export function evaluateManifests(
  manifests: readonly ManifestFile[],
  directories: VersionDirectories,
): ManifestEvaluation {
  const contentByPath = new Map<string, string>();
  for (const manifest of manifests) contentByPath.set(manifest.path, manifest.content);
  const sorted = [...contentByPath.keys()].toSorted();
  const present = new Set(sorted);
  const required = requiredManifests(directories);
  if (sorted.length === 0)
    return {
      manifests: { status: "missing", files: sorted, directories },
      blocker: "MANIFESTS_MISSING",
    };
  if (!sorted.some((path) => supportedManifestNames.has(manifestBasename(path))))
    return {
      manifests: { status: "invalid", files: sorted, directories },
      blocker: "MANIFESTS_INVALID",
    };
  const invalidContent = sorted.some(
    (path) => !manifestContentIsValid(path, contentByPath.get(path) ?? ""),
  );
  if (invalidContent)
    return {
      manifests: { status: "invalid", files: sorted, directories },
      blocker: "MANIFESTS_INVALID",
    };
  const missing = required.some((path) => !present.has(path));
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
