import {
  RELEASE_PLAN_BLOCKER_DEFINITIONS,
  type ReleasePlanBlockerCode,
  type ReleasePlanProvider,
} from "../release-plan/model.ts";

export type MigrationBlockerCode =
  | ReleasePlanBlockerCode
  | "LEGACY_REVIEW_MISSING"
  | "LEGACY_REVIEW_INVALID"
  | "LEGACY_PROVIDER_MISMATCH"
  | "LEGACY_PROPOSAL_UNKNOWN"
  | "LEGACY_PROPOSAL_UNAVAILABLE"
  | "LEGACY_PROPOSAL_PENDING"
  | "LEGACY_PROPOSAL_STALE"
  | "LEGACY_PUBLICATION_MISSING"
  | "LEGACY_BASELINE_CONFLICT"
  | "LEGACY_BASELINE_AMBIGUOUS"
  | "LEGACY_LANDING_MISSING"
  | "LEGACY_LANDING_CONFLICT"
  | "LEGACY_CHANGELOG_MISSING"
  | "LEGACY_CHANGELOG_CONFLICT"
  | "LEGACY_MAPPING_INVALID";

export const MIGRATION_BLOCKER_DEFINITIONS = {
  LEGACY_REVIEW_MISSING: { message: "A legacy review or explicit adoption boundary is required." },
  LEGACY_REVIEW_INVALID: { message: "The legacy review record is malformed or incomplete." },
  LEGACY_PROVIDER_MISMATCH: {
    message: "The legacy review provider does not match the selected provider.",
  },
  LEGACY_PROPOSAL_UNKNOWN: { message: "The legacy proposal state could not be established." },
  LEGACY_PROPOSAL_UNAVAILABLE: { message: "The legacy proposal could not be read completely." },
  LEGACY_PROPOSAL_PENDING: { message: "The legacy proposal must finish or close before adoption." },
  LEGACY_PROPOSAL_STALE: { message: "The legacy proposal is stale and requires explicit review." },
  LEGACY_PUBLICATION_MISSING: {
    message: "A merged legacy proposal has no verified published release.",
  },
  LEGACY_BASELINE_CONFLICT: {
    message: "Legacy baseline metadata contradicts the local Git evidence.",
  },
  LEGACY_BASELINE_AMBIGUOUS: { message: "Multiple explicit legacy baselines were supplied." },
  LEGACY_LANDING_MISSING: {
    message: "The release range has no complete reviewed legacy landing map.",
  },
  LEGACY_LANDING_CONFLICT: {
    message: "Legacy landing metadata contradicts native PR or Git evidence.",
  },
  LEGACY_CHANGELOG_MISSING: {
    message: "The historical changelog is unavailable at the reviewed source.",
  },
  LEGACY_CHANGELOG_CONFLICT: {
    message: "A historical artifact does not match its reviewed digest.",
  },
  LEGACY_MAPPING_INVALID: { message: "The legacy landing map is malformed or incomplete." },
} as const;

export interface MigrationBlocker {
  readonly code: MigrationBlockerCode;
  readonly message: string;
}

export function makeMigrationBlocker(code: MigrationBlockerCode): MigrationBlocker {
  const definitions: Record<MigrationBlockerCode, { readonly message: string }> = {
    ...RELEASE_PLAN_BLOCKER_DEFINITIONS,
    ...MIGRATION_BLOCKER_DEFINITIONS,
  };
  return { code, message: definitions[code].message };
}

export interface LegacyReviewFile {
  readonly path: string;
  readonly sha256: string;
}

export interface LegacyReviewChange {
  readonly number: number;
  readonly title: string;
  readonly author: string | null;
  readonly requiredAction: string | null;
}

export interface LegacyReview {
  readonly schema: 1;
  readonly provider: ReleasePlanProvider;
  readonly producer: string;
  readonly repository: string;
  readonly branch: "main";
  readonly baseline: string;
  readonly source: string;
  readonly previousVersion: string | null;
  readonly changes: readonly LegacyReviewChange[];
  readonly version: string;
  readonly files: readonly LegacyReviewFile[];
}

export type LegacyProposalState = "open" | "ready" | "approved" | "stale" | "merged" | "closed";

export interface LegacyProposalObservation {
  readonly state: LegacyProposalState;
  readonly head?: string | undefined;
  readonly landing?: string | undefined;
  readonly published?: boolean | undefined;
}

export interface LegacyCommitMapping {
  readonly sha: string;
  readonly tree: string;
  readonly parents: readonly string[];
  readonly subject: string;
  readonly authorName: string;
  readonly authorEmail: string;
}

export interface LegacyLandingMapping {
  readonly schema: 1;
  readonly repository: string;
  readonly pullRequest: number;
  readonly target: "main" | `v${string}`;
  readonly baseline: boolean;
  readonly base: LegacyCommitMapping;
  readonly head: LegacyCommitMapping;
  readonly landing: LegacyCommitMapping;
  readonly originals: readonly LegacyCommitMapping[];
}

export interface MigrationBaseline {
  readonly kind: "stable-tag" | "start-sha" | "legacy-landing";
  readonly reference: string;
  readonly commitSha: string;
  readonly version: string | null;
}

export interface MigrationReport {
  readonly schemaVersion: 1;
  readonly command: "migrate";
  readonly mode: "read-only";
  readonly repository: string;
  readonly status: "ready" | "pending" | "retired" | "blocked";
  readonly baseline: MigrationBaseline | null;
  readonly mappings: readonly LegacyLandingMapping[];
  readonly historicalChangelog: { readonly sha256: string; readonly bytes: number } | null;
  readonly blockers: readonly MigrationBlocker[];
  readonly safeAction: string;
}
