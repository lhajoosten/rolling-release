import type { VersionDirectories } from "../versions/version-paths.ts";

export const BLOCKER_DEFINITIONS = {
  CONFIG_INVALID: {
    area: "config",
    message: "The release configuration is missing required structure or has invalid values.",
  },
  WORKSPACE_EVIDENCE_INVALID: {
    area: "workspace",
    message: "The workspace contains an unsafe or unreadable evidence path.",
  },
  PROVIDER_UNSUPPORTED: {
    area: "provider",
    message: "The configured provider is not supported by this build.",
  },
  PROVIDER_AUTH_MISSING: {
    area: "provider",
    message: "Provider authentication is missing or rejected.",
  },
  PROVIDER_UNREACHABLE: {
    area: "provider",
    message: "The provider could not be reached.",
  },
  PROVIDER_READ_FAILED: {
    area: "provider",
    message: "The provider returned an invalid or incomplete response.",
  },
  REPOSITORY_MISMATCH: {
    area: "provider",
    message: "The provider repository does not match the requested repository.",
  },
  REPOSITORY_ARCHIVED: {
    area: "provider",
    message: "The provider repository is archived.",
  },
  PROVIDER_OBJECT_FORMAT_UNQUALIFIED: {
    area: "provider",
    message: "The provider object format is not qualified for release writes.",
  },
  RELEASE_BRANCH_MISSING: {
    area: "release-branch",
    message: "The main release branch was not found.",
  },
  RELEASE_BRANCH_NOT_DEFAULT: {
    area: "release-branch",
    message: "The main release branch is not the provider default branch.",
  },
  MAIN_PROTECTION_MISSING: {
    area: "protection",
    message: "The default branch lacks the required pull-request protection rule.",
  },
  MAIN_REQUIRE_UP_TO_DATE_MISSING: {
    area: "protection",
    message: "The default branch protection does not require up-to-date branches.",
  },
  MAIN_LINEAR_HISTORY_MISSING: {
    area: "protection",
    message: "The default branch protection does not require linear history.",
  },
  TAG_PROTECTION_MISSING: {
    area: "protection",
    message: "Stable tags lack the required v* protection rule.",
  },
  BRANCH_WRITE_SCOPE_MISSING: {
    area: "branch-write-scope",
    message: "The current identity cannot write the proposal branch scope.",
  },
  CI_IDENTITY_MISSING: {
    area: "ci-identity",
    message: "No supported CI identity was detected.",
  },
  CI_IDENTITY_REPOSITORY_MISMATCH: {
    area: "ci-identity",
    message: "The CI identity belongs to a different repository.",
  },
  CI_IDENTITY_UNVERIFIED: {
    area: "ci-identity",
    message: "The CI identity is not a trusted protected-main credential.",
  },
  PIN_MISSING: {
    area: "pin",
    message: "No Rolling Release source pin was found in the workflow imports.",
  },
  PIN_AMBIGUOUS: {
    area: "pin",
    message: "Multiple Rolling Release source pins were found.",
  },
  PIN_LOCK_MISMATCH: {
    area: "pin",
    message: "The Source lockfile does not match the pinned Rolling Release revision.",
  },
  PIN_UNREACHABLE: {
    area: "pin",
    message: "The pinned Rolling Release revision is not reachable.",
  },
  PIN_RUNTIME_MISMATCH: {
    area: "pin",
    message: "The workflow runtime revision does not match its active Rolling Release import.",
  },
  PIN_AUTH_MISSING: {
    area: "pin",
    message: "The provider repository could not be read with the available authorization.",
  },
  PIN_UNAVAILABLE: {
    area: "pin",
    message: "The provider repository could not be reached to verify the pinned revision.",
  },
  BASELINE_MISSING: {
    area: "baseline",
    message: "No stable tag or reviewed start commit defines a release baseline.",
  },
  BASELINE_UNREACHABLE: {
    area: "baseline",
    message: "The release baseline is not reachable from the release branch.",
  },
  BASELINE_AMBIGUOUS: {
    area: "baseline",
    message: "The reachable stable tag history is not linear.",
  },
  BASELINE_EVIDENCE_CONFLICT: {
    area: "baseline",
    message: "Published releases and local stable tags disagree about the release baseline.",
  },
  BASELINE_OBJECT_FORMAT_MISMATCH: {
    area: "baseline",
    message: "The release baseline mixes incompatible Git object formats.",
  },
  GIT_UNAVAILABLE: {
    area: "git",
    message: "The local Git checkout could not be inspected.",
  },
  MANIFESTS_MISSING: {
    area: "manifests",
    message: "Required release manifests are missing.",
  },
  MANIFESTS_INVALID: {
    area: "manifests",
    message: "The workspace does not contain an actual supported release manifest.",
  },
  REGISTRY_UNCONFIGURED: {
    area: "registry",
    message: "Image publication is enabled without a configured registry repository.",
  },
  REGISTRY_CREDENTIALS_MISSING: {
    area: "registry",
    message: "Image publication is enabled without registry credentials.",
  },
  REGISTRY_UNREACHABLE: {
    area: "registry",
    message: "The registry could not be reached.",
  },
  REGISTRY_UNAUTHORIZED: {
    area: "registry",
    message: "The registry rejected the configured credentials.",
  },
  REGISTRY_CONFIG_INVALID: {
    area: "registry",
    message: "The registry configuration is invalid.",
  },
  REGISTRY_UNVERIFIED: {
    area: "registry",
    message: "Registry permission was not verified by the credential-free doctor probe.",
  },
  LEGACY_REVIEW_PRESENT: {
    area: "legacy-review",
    message: "A legacy release review record requires explicit migration review.",
  },
} as const;

export type BlockerCode = keyof typeof BLOCKER_DEFINITIONS;
export type BlockerArea = (typeof BLOCKER_DEFINITIONS)[BlockerCode]["area"];

export interface DoctorBlocker {
  readonly code: BlockerCode;
  readonly area: BlockerArea;
  readonly message: string;
}

export function makeBlocker(code: BlockerCode): DoctorBlocker {
  return { code, ...BLOCKER_DEFINITIONS[code] };
}

export type ProviderKind = "source" | "github";

export interface ProviderMetadataReport {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly visibility: string;
  readonly objectFormat: string;
  readonly defaultBranch: string;
  readonly archived: boolean;
  readonly viewerCanAdminister: boolean;
}

export interface ProviderCapabilities {
  readonly repository: boolean;
  readonly branchRules: boolean;
  readonly tagRules: boolean;
  readonly releases: boolean;
  readonly commitLookup: boolean;
}

export interface ProviderReport {
  readonly kind: ProviderKind;
  readonly status: "ok" | "blocked";
  readonly capabilities: ProviderCapabilities;
  readonly metadata: ProviderMetadataReport | null;
}

export interface BranchRuleReport {
  readonly pattern: string;
  readonly requirePull: boolean;
  readonly requiredChecks: readonly string[];
  readonly requireUpToDate: boolean;
  readonly requireLinearHistory: boolean;
  readonly requiredApprovals: number;
  readonly dismissStaleApprovals: boolean;
}

export interface TagRuleReport {
  readonly pattern: string;
}

export interface ReleaseBranchReport {
  readonly name: "main";
  readonly defaultBranch: string | null;
  readonly matchesDefault: boolean;
  readonly exists: boolean;
}

export interface ProtectionReport {
  readonly branchRule: BranchRuleReport | null;
  readonly tagRule: TagRuleReport | null;
}

export interface BranchWriteScopeReport {
  readonly proposalBranch: "release/next";
  readonly allowed: boolean;
  readonly evidence: "provider-metadata" | "protected-ci" | "unknown" | "unavailable";
}

export interface CiIdentityObservation {
  readonly kind: "source" | "local";
  readonly detected: boolean;
  readonly actor: string | null;
  readonly repository: string | null;
  readonly sourceRepository: string | null;
  readonly jobId: string | null;
  readonly ref: string | null;
  readonly sourceRef: string | null;
  readonly event: string | null;
  readonly sourceRevision: string | null;
  readonly contextRevision: string | null;
  readonly trust: "protected" | "trusted" | "unknown";
  readonly protectedInvocation: boolean;
  readonly credentialPresent: boolean;
}

export interface CiIdentityReport extends CiIdentityObservation {
  readonly verified: boolean;
}

export type PinStatus =
  | "reachable"
  | "lock-mismatch"
  | "ambiguous"
  | "missing"
  | "unreachable"
  | "unverified";

export interface PinReport {
  readonly status: PinStatus;
  readonly repository: string | null;
  readonly commitSha: string | null;
  readonly workflowPath: string | null;
  readonly lockPresent: boolean;
  readonly lockConsistent: boolean;
  readonly reachable: boolean;
}

export type BaselineStatus = "ok" | "missing" | "unreachable" | "unavailable";
export type BaselineKind = "stable-tag" | "start-sha";

export interface BaselineReport {
  readonly status: BaselineStatus;
  readonly kind: BaselineKind | null;
  readonly reference: string | null;
  readonly commitSha: string | null;
  readonly reachable: boolean;
}

export interface ManifestFile {
  readonly path: string;
  readonly content: string;
}

export interface ManifestsReport {
  readonly status: "ok" | "missing" | "invalid";
  readonly files: readonly string[];
  readonly directories: VersionDirectories;
}

export type RegistryStatus =
  | "disabled"
  | "unconfigured"
  | "credentials-missing"
  | "unreachable"
  | "unauthorized"
  | "invalid"
  | "unverified"
  | "ready";

export interface RegistryProbe {
  readonly enabled: boolean;
  readonly status: RegistryStatus;
  readonly repository: string | null;
  readonly credentialPresent: boolean;
}

export interface LegacyReviewReport {
  readonly present: boolean;
  readonly migrationRequired: boolean;
}

export interface DoctorReport {
  readonly schemaVersion: 1;
  readonly command: "doctor";
  readonly mode: "read-only";
  readonly observedAt: string;
  readonly ok: boolean;
  readonly repository: string;
  readonly provider: ProviderReport;
  readonly releaseBranch: ReleaseBranchReport;
  readonly protection: ProtectionReport;
  readonly branchWriteScope: BranchWriteScopeReport;
  readonly ciIdentity: CiIdentityReport;
  readonly pin: PinReport;
  readonly baseline: BaselineReport;
  readonly manifests: ManifestsReport;
  readonly registry: RegistryProbe;
  readonly legacyReview: LegacyReviewReport;
  readonly blockers: readonly DoctorBlocker[];
}
