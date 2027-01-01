import {
  makeImmutableProposal,
  makeProposalLifecycleBlocker,
  proposalIdempotencyKey,
  proposalContentEquals,
  releaseConfigDigest,
  reconcileProposalObservation,
  type BlockedProposalLifecycle,
  type ImmutableProposalRecord,
  type ProposalLifecycleBlockerCode,
  type ProposalLifecycleBlockerDetails,
  type ProposalLifecycleResult,
  type ProposalObservation,
} from "../domain/proposal/lifecycle.ts";
import type { ReleaseProposalResult } from "../domain/proposal/model.ts";
import type {
  ProposalCreateResult,
  ProposalDraft,
  ProposalLifecyclePort,
  ReleaseLifecyclePorts,
} from "../ports/lifecycle.ts";
import { generateHostedProposal } from "./propose-release.ts";

function blocked(
  code: ProposalLifecycleBlockerCode,
  proposal?: ImmutableProposalRecord,
  detail?: string,
): BlockedProposalLifecycle {
  const details: ProposalLifecycleBlockerDetails | undefined =
    proposal === undefined && detail === undefined
      ? undefined
      : {
          ...(proposal === undefined ? {} : { proposal }),
          ...(detail === undefined ? {} : { detail }),
        };
  return { status: "blocked", blockers: [makeProposalLifecycleBlocker(code, details)] };
}

function proposed(
  action: "created" | "existing",
  proposal: ImmutableProposalRecord,
): ProposalLifecycleResult {
  return { status: "proposed", action, proposal };
}

async function observe(
  port: ProposalLifecyclePort,
  desired: ImmutableProposalRecord,
): Promise<ProposalObservation> {
  try {
    return await port.observe({ repository: desired.repository, stream: desired.stream });
  } catch {
    return { state: "unknown", detail: "The proposal observation transport failed." };
  }
}

async function source(currentSource: () => Promise<string | null>): Promise<string | null> {
  try {
    return await currentSource();
  } catch {
    return null;
  }
}

function canCreate(port: ProposalLifecyclePort) {
  const capabilities = port.capabilities;
  return capabilities.createDraft && capabilities.atomicCreate && capabilities.immutableRefs;
}

async function checkAuthority(
  port: ProposalLifecyclePort,
  desired: ImmutableProposalRecord,
  observed?: ImmutableProposalRecord,
): Promise<BlockedProposalLifecycle | null> {
  if (port.observePublication === undefined) return blocked("PROPOSAL_UNKNOWN", observed);
  try {
    const publication = await port.observePublication({
      repository: desired.repository,
      stream: desired.stream,
    });
    if (publication.pending) return blocked("PUBLICATION_PENDING", observed, publication.detail);
    if (typeof publication.pending !== "boolean") return blocked("PROPOSAL_UNKNOWN", observed);
    const head = await port.readProtectedHead(desired.repository);
    if (!canCreate(port)) return blocked("PROPOSAL_WRITE_UNSUPPORTED", observed);
    if (!port.capabilities.consistentReads || head === null)
      return blocked("PROPOSAL_UNKNOWN", observed);
    return head === desired.source ? null : blocked("STALE_PROPOSAL", observed);
  } catch {
    return blocked(
      "PROPOSAL_UNKNOWN",
      observed,
      "Protected source or publication status could not be verified.",
    );
  }
}

/**
 * Reconciles one immutable identity. A lost write is never followed by another create in this call.
 */
export async function reconcileProposalLifecycle(
  draft: ProposalDraft,
  currentSource: () => Promise<string | null>,
  port: ProposalLifecyclePort,
): Promise<ProposalLifecycleResult> {
  const desired = draft.record;
  if (!canCreate(port)) return blocked("PROPOSAL_WRITE_UNSUPPORTED");
  if (!port.capabilities.consistentReads) return blocked("PROPOSAL_UNKNOWN");
  const initial = await observe(port, desired);
  const authority = await checkAuthority(
    port,
    desired,
    initial.state === "present" ? initial.proposal : undefined,
  );
  if (authority) return authority;
  const initialSource = await source(currentSource);
  const decision = reconcileProposalObservation(desired, initial, initialSource, port.capabilities);
  if (decision.action === "noop") return proposed("existing", decision.proposal);
  if (decision.action === "blocked") return { status: "blocked", blockers: [decision.blocker] };

  const beforeWrite = await source(currentSource);
  if (beforeWrite !== desired.source) return blocked("STALE_PROPOSAL");

  const changed = await checkAuthority(port, desired);
  if (changed) return changed;
  const write = await createOnce(port, draft);
  const failure = creationFailure(write, desired);
  if (failure) return failure;
  return verifyCreation(port, desired, currentSource, write.status);
}

function creationFailure(
  write: ProposalCreateResult,
  desired: ImmutableProposalRecord,
): BlockedProposalLifecycle | null {
  if (write.status === "denied") return blocked("PROPOSAL_WRITE_DENIED", undefined, write.detail);
  if (write.status === "conflict")
    return blocked(
      "PROPOSAL_CONFLICT",
      write.proposal,
      "Another writer created a conflicting proposal.",
    );
  if (
    write.status !== "lost" &&
    (!proposalContentEquals(desired, write.proposal) ||
      (write.proposal.state !== "open" &&
        !(write.status === "existing" && write.proposal.state === "ready")))
  )
    return blocked(
      "PROPOSAL_CONFLICT",
      undefined,
      "The returned draft contradicts the requested proposal.",
    );
  return null;
}

async function createOnce(
  port: ProposalLifecyclePort,
  draft: ProposalDraft,
): Promise<ProposalCreateResult> {
  try {
    return await port.create({ ...draft, idempotencyKey: proposalIdempotencyKey(draft.record) });
  } catch {
    return { status: "lost", detail: "The proposal write response was lost." };
  }
}

async function verifyCreation(
  port: ProposalLifecyclePort,
  desired: ImmutableProposalRecord,
  currentSource: () => Promise<string | null>,
  status: ProposalCreateResult["status"],
): Promise<ProposalLifecycleResult> {
  const after = await observe(port, desired);
  const authority = await checkAuthority(
    port,
    desired,
    after.state === "present" ? after.proposal : undefined,
  );
  if (authority) return authority;
  const afterSource = await source(currentSource);
  if (after.state === "unknown") return blocked("PROPOSAL_UNKNOWN", undefined, after.detail);
  if (afterSource === null || afterSource !== desired.source)
    return blocked("STALE_PROPOSAL", after.state === "present" ? after.proposal : undefined);

  if (after.state === "present") return verifyObserved(port, desired, after, afterSource, status);
  return blocked(status === "lost" ? "PROPOSAL_WRITE_UNVERIFIED" : "PROPOSAL_WRITE_FAILED");
}

function verifyObserved(
  port: ProposalLifecyclePort,
  desired: ImmutableProposalRecord,
  after: ProposalObservation,
  afterSource: string,
  status: ProposalCreateResult["status"],
): ProposalLifecycleResult {
  const verified = reconcileProposalObservation(desired, after, afterSource, port.capabilities);
  if (verified.action === "noop")
    return proposed(status === "created" ? "created" : "existing", verified.proposal);
  if (verified.action === "blocked") return { status: "blocked", blockers: [verified.blocker] };

  if (status === "lost") return blocked("PROPOSAL_WRITE_UNVERIFIED");
  return blocked("PROPOSAL_WRITE_FAILED");
}

/** Hosted proposal mode generates in memory, reconciles, and never publishes a local directory. */
export async function proposeHostedRelease(
  ports: ReleaseLifecyclePorts,
  enableWrites: boolean,
): Promise<ReleaseProposalResult | ProposalLifecycleResult> {
  if (!enableWrites) return blocked("WRITES_DISABLED");
  if (
    !ports.lifecycle.capabilities.createDraft ||
    !ports.lifecycle.capabilities.atomicCreate ||
    !ports.lifecycle.capabilities.immutableRefs
  )
    return blocked("PROPOSAL_WRITE_UNSUPPORTED");
  if (!ports.lifecycle.capabilities.consistentReads) return blocked("PROPOSAL_UNKNOWN");

  const generated = await generateHostedProposal(ports);
  if (!generated.ok) return generated.result;
  const { prepared } = generated;

  let desired: ImmutableProposalRecord;
  try {
    desired = makeImmutableProposal(
      generated.manifest,
      prepared.plan,
      releaseConfigDigest(prepared.config),
    );
  } catch {
    return blocked("PROPOSAL_MANIFEST_INVALID");
  }

  const currentSource = async (): Promise<string | null> => {
    const snapshot = await ports.git.readSnapshot();
    if (
      !snapshot.ok ||
      snapshot.branch !== prepared.plan.releaseBranch ||
      snapshot.headSha === null
    )
      return null;
    return snapshot.headSha;
  };
  return reconcileProposalLifecycle(
    { record: desired, pullRequestBody: generated.pullRequestBody },
    currentSource,
    ports.lifecycle,
  );
}
