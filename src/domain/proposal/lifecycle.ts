import type { FrozenSubject } from "../release-plan/normalization.ts";
import { createHash } from "node:crypto";

import type { ReleaseConfig } from "../config/release-config.ts";
import { gitObjectFormat, isFullGitObjectId, type GitObjectFormat } from "../git/object-id.ts";
import type { ReleasePlanBaseline } from "../release-plan/model.ts";
import type { PlannedReleasePlan } from "../release-plan/model.ts";
import { canonicalJson } from "../release-plan/planner.ts";
import type {
  ProposalFileChange,
  ProposalInputFile,
  ProposalManifest,
  ProposalTreeEntry,
} from "./model.ts";

export const PROPOSAL_STREAM = "release/next" as const;
export type ProposalStream = typeof PROPOSAL_STREAM;
export type ProposalState = "open" | "ready" | "closed" | "merged";

export const PROPOSAL_LIFECYCLE_BLOCKER_DEFINITIONS = {
  WRITES_DISABLED: {
    message: "Hosted proposal writes require explicit protected enablement.",
    retryable: false,
    safeAction: "Use read-only propose or explicitly enable a qualified writer.",
  },
  PUBLICATION_PENDING: {
    message: "A merged release is awaiting tag or release completion.",
    retryable: false,
    safeAction: "Finish the original publication before allocating another proposal version.",
  },
  PROPOSAL_WRITE_UNSUPPORTED: {
    message: "The provider has not proven immutable, atomic proposal writes.",
    retryable: false,
    safeAction: "Keep writes disabled or use a separately qualified provider adapter.",
  },
  STALE_PROPOSAL: {
    message: "The release branch no longer matches the immutable proposal source.",
    retryable: false,
    safeAction: "Close or retire the old proposal and plan the next cycle explicitly.",
  },
  PROPOSAL_CONFLICT: {
    message: "The observed proposal contradicts the immutable plan or another writer won.",
    retryable: false,
    safeAction: "Inspect the recorded proposal; do not overwrite or force-update it.",
  },
  PROPOSAL_RETIREMENT_REQUIRED: {
    message: "A closed proposal must be retired by the owner before a replacement is planned.",
    retryable: false,
    safeAction: "Perform the explicit owner close/replan action; no automatic rewrite is allowed.",
  },
  PROPOSAL_UNKNOWN: {
    message: "The authoritative proposal state could not be observed completely.",
    retryable: true,
    safeAction: "Retry the identical read-only observation with the original identity.",
  },
  PROPOSAL_WRITE_UNVERIFIED: {
    message: "A proposal write response was lost and its result remains unverified.",
    retryable: true,
    safeAction: "Repeat the identical operation only after authoritative read-back converges.",
  },
  PROPOSAL_WRITE_DENIED: {
    message: "The provider denied the proposal mutation.",
    retryable: false,
    safeAction: "Review effective permissions without substituting credentials.",
  },
  PROPOSAL_WRITE_FAILED: {
    message: "The provider did not verify the requested proposal transition.",
    retryable: true,
    safeAction: "Reobserve the exact proposal before any further action.",
  },
  PROPOSAL_MANIFEST_INVALID: {
    message: "The generated proposal manifest cannot be bound to an immutable record.",
    retryable: false,
    safeAction: "Regenerate from the reviewed source without publishing a partial proposal.",
  },
} as const;

export type ProposalLifecycleBlockerCode = keyof typeof PROPOSAL_LIFECYCLE_BLOCKER_DEFINITIONS;

export interface ProposalLifecycleBlockerDetails {
  readonly proposal?: ImmutableProposalRecord;
  readonly detail?: string;
}

export interface ProposalLifecycleBlocker {
  readonly code: ProposalLifecycleBlockerCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly safeAction: string;
  readonly details?: ProposalLifecycleBlockerDetails;
}

export function makeProposalLifecycleBlocker(
  code: ProposalLifecycleBlockerCode,
  details?: ProposalLifecycleBlockerDetails,
): ProposalLifecycleBlocker {
  const definition = PROPOSAL_LIFECYCLE_BLOCKER_DEFINITIONS[code];
  return {
    code,
    message: definition.message,
    retryable: definition.retryable,
    safeAction: definition.safeAction,
    ...(details === undefined ? {} : { details }),
  };
}

export interface ImmutableProposalRecord {
  readonly normalizations?: readonly FrozenSubject[];
  readonly schema: 1;
  readonly id: string;
  readonly repository: string;
  readonly stream: ProposalStream;
  readonly baseline: ReleasePlanBaseline;
  readonly source: string;
  readonly producer: string;
  readonly configDigest: string;
  readonly planDigest: string;
  readonly version: string;
  readonly head: string;
  readonly tree: string;
  readonly objectFormat: GitObjectFormat;
  readonly state: ProposalState;
  readonly title: string;
  readonly body: string;
  readonly files: readonly ProposalFileChange[];
  readonly inputs: readonly ProposalInputFile[];
  readonly treeEntries: readonly ProposalTreeEntry[];
  readonly manifestDigest: string;
}

export type ProposalObservation =
  | { readonly state: "absent" }
  | { readonly state: "present"; readonly proposal: ImmutableProposalRecord }
  | { readonly state: "unknown"; readonly detail?: string };

export interface ProposalLifecycleCapabilities {
  readonly createDraft: boolean;
  readonly atomicCreate: boolean;
  readonly immutableRefs: boolean;
  readonly consistentReads: boolean;
  readonly closePullRequest: boolean;
}

export type ProposalReconciliation =
  | { readonly action: "noop"; readonly proposal: ImmutableProposalRecord }
  | { readonly action: "create" }
  | { readonly action: "blocked"; readonly blocker: ProposalLifecycleBlocker };

export interface ProposedProposalLifecycle {
  readonly status: "proposed";
  readonly action: "created" | "existing";
  readonly proposal: ImmutableProposalRecord;
}

export interface BlockedProposalLifecycle {
  readonly status: "blocked";
  readonly blockers: readonly ProposalLifecycleBlocker[];
}

export type ProposalLifecycleResult = ProposedProposalLifecycle | BlockedProposalLifecycle;

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

export function releaseConfigDigest(config: ReleaseConfig): string {
  return digest(config);
}

function manifestDigest(manifest: ProposalManifest): string {
  return digest(manifest);
}

function identity(record: ImmutableProposalRecord): unknown {
  return {
    repository: record.repository,
    stream: record.stream,
    baseline: record.baseline,
    source: record.source,
    planDigest: record.planDigest,
  };
}

export function proposalIdempotencyKey(record: ImmutableProposalRecord): string {
  return digest(identity(record));
}

export function proposalContentEquals(
  left: ImmutableProposalRecord,
  right: ImmutableProposalRecord,
): boolean {
  return (
    canonicalJson({ ...left, state: undefined }) === canonicalJson({ ...right, state: undefined })
  );
}

function blocked(
  code: ProposalLifecycleBlockerCode,
  proposal?: ImmutableProposalRecord,
  detail?: string,
): ProposalReconciliation {
  const details =
    proposal === undefined && detail === undefined
      ? undefined
      : {
          ...(proposal === undefined ? {} : { proposal }),
          ...(detail === undefined ? {} : { detail }),
        };
  return { action: "blocked", blocker: makeProposalLifecycleBlocker(code, details) };
}

function validatePlanBinding(manifest: ProposalManifest, plan: PlannedReleasePlan): void {
  if (
    manifest.repository !== plan.repository ||
    manifest.provider !== plan.provider ||
    manifest.source !== plan.source ||
    manifest.producer !== plan.producer ||
    manifest.plan.digest !== plan.digest ||
    manifest.plan.version !== plan.version
  )
    throw new Error("The proposal manifest and release plan disagree.");
}

function validateReleaseContext(manifest: ProposalManifest, plan: PlannedReleasePlan): void {
  if (
    manifest.releaseBranch !== plan.releaseBranch ||
    manifest.date !== plan.date ||
    manifest.objectFormat !== plan.objectFormat ||
    canonicalJson(manifest.plan.baseline) !== canonicalJson(plan.baseline) ||
    plan.title !== `chore(release): v${plan.version}`
  )
    throw new Error("The proposal manifest and release plan disagree.");
}

function validateProposalObjects(manifest: ProposalManifest): void {
  if (
    !isFullGitObjectId(manifest.head) ||
    !isFullGitObjectId(manifest.tree.oid) ||
    gitObjectFormat(manifest.head) !== manifest.objectFormat ||
    gitObjectFormat(manifest.tree.oid) !== manifest.objectFormat
  )
    throw new Error("The proposal head or tree has an invalid object identity.");
}

export function makeImmutableProposal(
  manifest: ProposalManifest,
  plan: PlannedReleasePlan,
  configDigest: string,
): ImmutableProposalRecord {
  if (manifest.plan.baseline === null) throw new Error("A planned proposal requires a baseline.");
  validatePlanBinding(manifest, plan);
  validateReleaseContext(manifest, plan);
  validateProposalObjects(manifest);

  const normalizations = plan.changes
    .flatMap((c) => (c.normalization ? [c.normalization] : []))
    .toSorted((a, b) => (a.sha < b.sha ? -1 : 1));
  const recordWithoutIdentity: Omit<ImmutableProposalRecord, "id"> = {
    schema: 1,
    repository: manifest.repository,
    ...(normalizations.length ? { normalizations } : {}),
    stream: PROPOSAL_STREAM,
    baseline: manifest.plan.baseline,
    source: manifest.source,
    producer: manifest.producer,
    configDigest,
    planDigest: manifest.plan.digest,
    version: manifest.plan.version,
    head: manifest.head,
    tree: manifest.tree.oid,
    objectFormat: manifest.objectFormat,
    state: "open",
    title: plan.title,
    body: plan.notes,
    files: manifest.files,
    inputs: manifest.inputs,
    treeEntries: manifest.tree.entries,
    manifestDigest: manifestDigest(manifest),
  };
  const id = digest({
    ...recordWithoutIdentity,
    state: undefined,
  });
  return { ...recordWithoutIdentity, id };
}

export function reconcileProposalObservation(
  desired: ImmutableProposalRecord,
  observation: ProposalObservation,
  currentSource: string | null,
  capabilities: ProposalLifecycleCapabilities,
): ProposalReconciliation {
  if (observation.state === "unknown")
    return blocked("PROPOSAL_UNKNOWN", undefined, observation.detail);
  const unavailable = checkObservation(desired, observation, currentSource, capabilities);
  if (unavailable) return unavailable;
  return decideAvailable(desired, observation, capabilities);
}

function checkObservation(
  desired: ImmutableProposalRecord,
  observation: ProposalObservation,
  currentSource: string | null,
  capabilities: ProposalLifecycleCapabilities,
): ProposalReconciliation | null {
  if (!capabilities.consistentReads) return blocked("PROPOSAL_UNKNOWN");
  if (currentSource === null || currentSource !== desired.source)
    return blocked(
      "STALE_PROPOSAL",
      observation.state === "present" ? observation.proposal : undefined,
    );

  return null;
}

function decideAvailable(
  desired: ImmutableProposalRecord,
  observation: Exclude<ProposalObservation, { state: "unknown" }>,
  capabilities: ProposalLifecycleCapabilities,
): ProposalReconciliation {
  if (observation.state === "present") {
    const observed = observation.proposal;
    if (observed.state === "closed") return blocked("PROPOSAL_RETIREMENT_REQUIRED", observed);
    if (observed.state === "merged") return blocked("PROPOSAL_CONFLICT", observed);
    if (!proposalContentEquals(desired, observed)) return blocked("PROPOSAL_CONFLICT", observed);
    return { action: "noop", proposal: observed };
  }

  if (!capabilities.createDraft || !capabilities.atomicCreate || !capabilities.immutableRefs)
    return blocked("PROPOSAL_WRITE_UNSUPPORTED");

  return { action: "create" };
}
