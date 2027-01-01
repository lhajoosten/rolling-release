import type { DraftSummaryReceipt } from "../release-plan/model.ts";
import type { GitObjectFormat } from "../git/object-id.ts";
import type { ReleasePlanProvider } from "../release-plan/model.ts";

/** A release proposal blocker code. Every generated-proposal failure is typed. */
export const PROPOSAL_BLOCKER_DEFINITIONS = {
  GENERATION_CANCELLED: { message: "Proposal generation was interrupted before publication." },
  PUBLICATION_UNAVAILABLE: { message: "Atomic no-replace directory publication is unavailable." },
  PLAN_BLOCKED: {
    message: "The verified release plan is blocked, so no proposal can be generated.",
  },
  PLAN_NOT_PLANNED: {
    message: "The verified release plan has no version, so there is nothing to propose.",
  },
  CONFIG_INVALID: {
    message: "The reviewed release configuration is invalid.",
  },
  VERSION_MISSING: {
    message: "A configured version scope root has no manifest.",
  },
  VERSION_DIVERGENT: {
    message: "A version file disagrees with the captured current version or its lockfile.",
  },
  VERSION_AMBIGUOUS: {
    message: "Version files or lockfile layouts disagree and cannot be updated as one scope.",
  },
  LAYOUT_UNSUPPORTED: {
    message: "The workspace or lockfile layout is unsupported by release proposals.",
  },
  INPUT_UNSAFE: {
    message: "A version input traverses symlinks, escapes its root or is not a regular file.",
  },
  VALIDATION_FAILED: {
    message: "Native ecosystem validation rejected the generated version files.",
  },
  TREE_MISMATCH: {
    message: "The generated proposal tree changed files outside the exact allowlist.",
  },
  OUTPUT_CONFLICT: {
    message: "The proposal output location already exists.",
  },
  GIT_UNAVAILABLE: {
    message: "The local Git checkout could not be inspected completely.",
  },
} as const;

export type ProposalBlockerCode = keyof typeof PROPOSAL_BLOCKER_DEFINITIONS;

export interface ProposalBlockerDetails {
  readonly path?: string;
  readonly ecosystem?: "node" | "python" | "cargo";
  readonly planBlockers?: readonly { readonly code: string }[];
  readonly detail?: string;
}

export interface ProposalBlocker {
  readonly code: ProposalBlockerCode;
  readonly message: string;
  readonly details?: ProposalBlockerDetails;
}

export function makeProposalBlocker(
  code: ProposalBlockerCode,
  details?: ProposalBlockerDetails,
): ProposalBlocker {
  return {
    code,
    ...PROPOSAL_BLOCKER_DEFINITIONS[code],
    ...(details === undefined ? {} : { details }),
  };
}

/** File mode carried by a proposal tree entry. */
export type ProposalFileMode = "regular" | "executable" | "symlink";

/** One entry of the complete proposal tree binding. */
export interface ProposalTreeEntry {
  readonly path: string;
  readonly mode: ProposalFileMode;
  readonly oid: string;
}

/** Line-ending observation of one changed file; bytes are always preserved exactly. */
export interface ProposalLineEndings {
  readonly input: "lf" | "crlf" | "mixed" | "none" | null;
  readonly output: "lf" | "crlf" | "mixed" | "none";
}

/** One allowlisted change between the source revision and the proposal tree. */
export interface ProposalFileChange {
  readonly path: string;
  readonly mode: ProposalFileMode;
  readonly inputOid: string | null;
  readonly inputSha256: string | null;
  readonly outputOid: string;
  readonly outputSha256: string;
  readonly lineEndings: ProposalLineEndings;
}

/** Input file read while planning the version scope, bound by revision OID and hash. */
export interface ProposalInputFile {
  readonly path: string;
  readonly oid: string;
  readonly sha256: string;
}

export interface ProposalEcosystemValidation {
  readonly ecosystem: "node" | "python" | "cargo";
  readonly command: string;
  readonly ok: boolean;
  readonly detail: string;
}

/** The reproducible proposal manifest binding plan, inputs, allowlist and complete tree. */
export interface ProposalManifest {
  readonly draftSummary?: DraftSummaryReceipt;
  readonly schemaVersion: 1;
  readonly command: "propose";
  readonly mode: "generate";
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly releaseBranch: "main";
  readonly producer: string;
  readonly source: string;
  readonly date: string;
  readonly objectFormat: GitObjectFormat;
  readonly publishImage: boolean;
  readonly plan: {
    readonly digest: string;
    readonly version: string;
    readonly baseline: {
      readonly kind: "stable-tag" | "start-sha";
      readonly reference: string;
      readonly commitSha: string;
      readonly version: string | null;
    } | null;
  };
  readonly scope: {
    readonly node: string | null;
    readonly python: string | null;
    readonly cargo: string | null;
  };
  readonly inputs: readonly ProposalInputFile[];
  readonly files: readonly ProposalFileChange[];
  readonly tree: {
    readonly oid: string;
    readonly entries: readonly ProposalTreeEntry[];
    readonly digest: string;
  };
  /** Deterministic commit whose parent is the reviewed source and whose tree is the proposal tree. */
  readonly head: string;
  readonly validation: readonly ProposalEcosystemValidation[];
}

/** Review input persisted in the tree; the external manifest binds the final tree. */
export interface ProposalReviewRecord {
  readonly schema: 1;
  readonly command: "propose";
  readonly mode: "generate";
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly releaseBranch: "main";
  readonly producer: string;
  readonly source: string;
  readonly date: string;
  readonly objectFormat: GitObjectFormat;
  readonly publishImage: boolean;
  readonly plan: ProposalManifest["plan"];
  readonly scope: ProposalManifest["scope"];
  readonly inputs: readonly ProposalInputFile[];
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  readonly validation: readonly ProposalEcosystemValidation[];
}

export interface ProposedReleaseProposal {
  readonly pullRequestBody: string;
  readonly status: "proposed";
  readonly manifest: ProposalManifest;
  readonly digest: string;
}

export interface BlockedReleaseProposal {
  readonly status: "blocked";
  readonly blockers: readonly ProposalBlocker[];
}

export type ReleaseProposalResult = ProposedReleaseProposal | BlockedReleaseProposal;
