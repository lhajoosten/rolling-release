import type { GitObjectFormat } from "../git/object-id.ts";

export type ReleasePlanProvider = "source" | "github" | "ado";
export type ReleasePlanStatus = "planned" | "pending" | "no-release" | "blocked";
export type ReleaseLandingKind = "squash" | "merge" | "stacked-squash" | "rebase";
export type ReleaseChangeSection = "features" | "bugfixes" | "documentation" | "maintenance";

export interface PublishedReleaseEvidence {
  readonly tag: string;
  readonly targetOid: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
}

export type OriginalCommitCorroboration =
  | { readonly kind: "local-git" }
  | {
      readonly kind: "captured";
      readonly capturedAt: string;
      readonly repository: string;
      readonly commitObject: string;
    };

export interface OriginalCommitEvidence {
  readonly sha: string;
  readonly subject: string;
  readonly author: string;
  readonly gitAuthor: {
    readonly name: string;
    readonly email: string;
  };
  readonly parents: readonly string[];
  readonly tree: string;
  readonly corroboration: OriginalCommitCorroboration;
}

export interface NativePullRequestEvidence {
  readonly number: number;
  readonly state: "merged";
  readonly commitCount: number;
  readonly base: {
    readonly repository: string;
    readonly ref: string;
    readonly sha: string;
  };
  readonly head: {
    readonly repository: string;
    readonly ref: string;
    readonly sha: string;
    readonly tree: string;
  };
  readonly landingKind: ReleaseLandingKind;
  readonly landings: readonly string[];
  readonly originalCommits: readonly OriginalCommitEvidence[];
  readonly requiredAction: string | null;
}

export interface DraftSummaryReceipt {
  readonly schema: 1;
  readonly policy: "rr-draft-highlights-v1";
  readonly planDigest: string;
  readonly modelProvider: string;
  readonly model: string;
  readonly selected: readonly number[];
}

export interface ReleasePlanEvidence {
  readonly draftSummary?: DraftSummaryReceipt | null;
  readonly normalizations?: readonly FrozenSubject[];
  readonly schema: 1;
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly releaseBranch: "main";
  readonly producer: string;
  readonly source: string;
  readonly date: string;
  readonly publishedReleases: readonly PublishedReleaseEvidence[];
  readonly pullRequests: readonly NativePullRequestEvidence[];
}

export const RELEASE_PLAN_BLOCKER_DEFINITIONS = {
  EVIDENCE_INVALID: {
    message: "The captured release evidence is malformed or incomplete.",
  },
  FORGE_UNAVAILABLE: {
    message: "The forge could not complete a bounded read-only collection.",
  },
  FORGE_EVIDENCE_INVALID: {
    message: "The forge returned malformed, truncated, or conflicting evidence.",
  },
  FORGE_PAGINATION_INVALID: {
    message: "The forge returned an invalid or repeated pagination cursor.",
  },
  CONFIG_INVALID: {
    message: "The reviewed release configuration is invalid.",
  },
  REPOSITORY_MISMATCH: {
    message: "The captured evidence belongs to a different repository.",
  },
  SNAPSHOT_MISMATCH: {
    message: "The captured source does not match the inspected release branch.",
  },
  GIT_UNAVAILABLE: {
    message: "The local Git checkout could not be inspected completely.",
  },
  OBJECT_FORMAT_MISMATCH: {
    message: "The evidence mixes incompatible Git object formats.",
  },
  BASELINE_MISSING: {
    message: "No stable tag or reviewed exclusive start commit defines the baseline.",
  },
  BASELINE_UNREACHABLE: {
    message: "The release baseline is not an ancestor of the captured source.",
  },
  BASELINE_AMBIGUOUS: {
    message: "The stable tags or published records do not identify one baseline.",
  },
  BASELINE_EVIDENCE_CONFLICT: {
    message: "Published releases and local Git tags disagree about the baseline.",
  },
  ASSOCIATION_MISSING: {
    message: "A first-parent landing has no verified native pull-request association.",
  },
  ASSOCIATION_AMBIGUOUS: {
    message: "A landing or original commit is claimed by multiple pull requests.",
  },
  ASSOCIATION_CONFLICT: {
    message: "The native pull-request evidence contradicts the verified Git range.",
  },
  MISSING_ORIGINAL_EVIDENCE: {
    message: "A merged pull-request footprint has no ordinary original commit evidence.",
  },
  CLASSIFICATION_UNKNOWN: {
    message: "An original commit subject has an unsupported or unknown classification.",
  },
  ATTRIBUTION_INVALID: {
    message: "An original commit does not have verified provider attribution.",
  },
  TARGET_MAJOR_INVALID: {
    message: "The reviewed target major is invalid or skips a major version.",
  },
  RELEASE_WRAPPER_IN_RANGE: {
    message: "A release or merge wrapper cannot be used as ordinary release content.",
  },
} as const;

export type ReleasePlanBlockerCode = keyof typeof RELEASE_PLAN_BLOCKER_DEFINITIONS;

export interface ReleasePlanBlockerDetails {
  readonly commitSha?: string;
  readonly subject?: string;
  readonly normalizationRequired?: boolean;
}

export interface ReleasePlanBlocker {
  readonly code: ReleasePlanBlockerCode;
  readonly message: string;
  readonly details?: ReleasePlanBlockerDetails;
}

export function makeReleasePlanBlocker(
  code: ReleasePlanBlockerCode,
  details?: ReleasePlanBlockerDetails,
): ReleasePlanBlocker {
  return {
    code,
    ...RELEASE_PLAN_BLOCKER_DEFINITIONS[code],
    ...(details === undefined ? {} : { details }),
  };
}

export interface ReleasePlanBaseline {
  readonly kind: "stable-tag" | "start-sha";
  readonly reference: string;
  readonly commitSha: string;
  readonly version: string | null;
}

export interface ReleasePlanChange {
  readonly normalization?: FrozenSubject;
  readonly pullRequest: number;
  readonly commitSha: string;
  readonly subject: string;
  readonly author: string;
  readonly section: ReleaseChangeSection;
  readonly breaking: boolean;
  readonly bump: 0 | 1 | 2 | 3;
}

interface ReleasePlanResultBase {
  readonly schemaVersion: 1;
  readonly command: "plan";
  readonly mode: "read-only";
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly releaseBranch: "main";
  readonly producer: string;
  readonly source: string;
  readonly date: string;
  readonly objectFormat: GitObjectFormat | null;
  readonly baseline: ReleasePlanBaseline | null;
  readonly range: readonly string[];
  readonly digest: string;
}

export interface PlannedReleasePlan extends ReleasePlanResultBase {
  readonly status: "planned";
  readonly version: string;
  readonly title: string;
  readonly notes: string;
  readonly changelog: string;
  readonly changes: readonly ReleasePlanChange[];
  readonly blockers: readonly [];
}

export interface UnplannedReleasePlan extends ReleasePlanResultBase {
  readonly status: "pending" | "no-release";
  readonly version: null;
  readonly title: null;
  readonly notes: null;
  readonly changelog: null;
  readonly changes: readonly ReleasePlanChange[];
  readonly blockers: readonly [];
}

export interface BlockedReleasePlan extends ReleasePlanResultBase {
  readonly status: "blocked";
  readonly version: null;
  readonly title: null;
  readonly notes: null;
  readonly changelog: null;
  readonly changes: readonly [];
  readonly blockers: readonly ReleasePlanBlocker[];
}

export type ReleasePlanResult = PlannedReleasePlan | UnplannedReleasePlan | BlockedReleasePlan;

export interface OriginalSubject {
  readonly sha: string;
  readonly original: string;
  readonly objectFormat: GitObjectFormat;
}
export interface FrozenSubject extends OriginalSubject {
  readonly schema: 1;
  readonly prompt: "rr-subject-v1";
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly model: string;
  readonly modelProvider: string;
  readonly result: {
    readonly sha: string;
    readonly type: string;
    readonly scope: string;
    readonly breaking: boolean;
    readonly summary: string;
    readonly status: "normalized";
  };
}
