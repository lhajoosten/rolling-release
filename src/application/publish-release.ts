import { canonicalJson } from "../domain/release-plan/planner.ts";
import {
  authorizeLanding,
  makeReleasePublicationBlocker,
  matchesRelease,
  matchesTag,
  publicationIdempotencyKey,
  reconcilePublicationObservation,
  type BlockedReleasePublication,
  type PublicationObservation,
  type PublicationStageCapabilities,
  type ReleasePublicationBlocker,
  type ReleasePublicationBlockerCode,
  type ReleasePublicationInput,
  type ReleasePublicationRecord,
  type ReleasePublicationResult,
  type ReleaseTagRecord,
  type VendorReleaseRecord,
} from "../domain/release/publication.ts";
import type { ForgeCommit } from "../domain/forge/model.ts";
import {
  makeImmutableProposal,
  proposalContentEquals,
  releaseConfigDigest,
  type ImmutableProposalRecord,
} from "../domain/proposal/lifecycle.ts";
import type { ReleaseProposalResult } from "../domain/proposal/model.ts";
import type {
  PublicationWriteResult,
  ReleasePublicationPorts,
  ReleasePublicationUseCasePorts,
} from "../ports/publication.ts";
import type { ReleaseAncestryEvidence } from "../domain/release/publication.ts";
import { generateHostedProposal } from "./propose-release.ts";

type StageResult<T> =
  | { readonly ok: true; readonly value: T; readonly action: "created" | "existing" }
  | { readonly ok: false; readonly blocker: ReleasePublicationBlocker };

function blocked(code: ReleasePublicationBlockerCode, detail?: string): BlockedReleasePublication {
  return {
    status: "blocked",
    blockers: [makeReleasePublicationBlocker(code, detail === undefined ? undefined : { detail })],
  };
}

async function observeSafely<T>(
  observation: () => Promise<PublicationObservation<T>>,
): Promise<PublicationObservation<T>> {
  try {
    return await observation();
  } catch {
    return { state: "unknown", detail: "The publication observation transport failed." };
  }
}

async function writeSafely<T>(
  write: () => Promise<PublicationWriteResult<T>>,
): Promise<PublicationWriteResult<T>> {
  try {
    return await write();
  } catch {
    return { status: "lost", detail: "The publication write response was lost." };
  }
}

async function authoritySafely(authority: () => Promise<boolean>): Promise<boolean | null> {
  try {
    return await authority();
  } catch {
    return null;
  }
}

function stageBlocked(code: ReleasePublicationBlockerCode, detail?: string): StageResult<never> {
  return {
    ok: false,
    blocker: makeReleasePublicationBlocker(code, detail === undefined ? undefined : { detail }),
  };
}

async function checkAuthority(authority: () => Promise<boolean>) {
  const valid = await authoritySafely(authority);
  if (valid === null) return stageBlocked("PUBLICATION_UNKNOWN");
  return valid ? null : stageBlocked("LANDING_STALE");
}

async function confirmPublication<T>(
  observe: () => Promise<PublicationObservation<T>>,
  matches: (actual: T) => boolean,
  capabilities: PublicationStageCapabilities,
  authority: () => Promise<boolean>,
  result: PublicationWriteResult<T>,
): Promise<StageResult<T>> {
  const after = await observeSafely(observe);
  const verified = reconcilePublicationObservation(after, matches, capabilities);
  if (verified.action === "noop") {
    // The initial identity may not yet have an assigned release ID or tag object ID.
    // A positive receipt binds those too. A lost response has no such evidence.
    if (
      (result.status === "created" || result.status === "existing") &&
      canonicalJson(result.value) !== canonicalJson(verified.value)
    )
      return stageBlocked(
        "PUBLICATION_CONFLICT",
        "The mutation receipt contradicts the authoritative read-back.",
      );
    const afterAuthority = await checkAuthority(authority);
    if (afterAuthority) return afterAuthority;
    return {
      ok: true,
      value: verified.value,
      action: result.status === "created" ? "created" : "existing",
    };
  }
  if (verified.action === "blocked") return { ok: false, blocker: verified.blocker };

  if (result.status === "lost") return stageBlocked("PUBLICATION_WRITE_UNVERIFIED");
  return stageBlocked("PUBLICATION_WRITE_FAILED");
}

async function reconcileStage<T>(
  observe: () => Promise<PublicationObservation<T>>,
  write: () => Promise<PublicationWriteResult<T>>,
  matches: (actual: T) => boolean,
  capabilities: PublicationStageCapabilities,
  authority: () => Promise<boolean>,
): Promise<StageResult<T>> {
  const initialAuthority = await checkAuthority(authority);
  if (initialAuthority) return initialAuthority;

  const initial = await observeSafely(observe);
  const decision = reconcilePublicationObservation(initial, matches, capabilities);
  if (decision.action === "noop") {
    const afterRead = await checkAuthority(authority);
    return afterRead ?? { ok: true, value: decision.value, action: "existing" };
  }
  if (decision.action === "blocked") return { ok: false, blocker: decision.blocker };

  const beforeWrite = await checkAuthority(authority);
  if (beforeWrite) return beforeWrite;

  const result = await writeSafely(write);
  if (result.status === "denied") return stageBlocked("PUBLICATION_WRITE_DENIED", result.detail);
  if (result.status === "conflict") return stageBlocked("PUBLICATION_CONFLICT", result.detail);

  return confirmPublication(observe, matches, capabilities, authority, result);
}

function publicationReadiness(
  publication: ReleasePublicationPorts["publication"],
): BlockedReleasePublication | null {
  if (!publication.capabilities.immutableTags) return blocked("PUBLICATION_UNSUPPORTED");
  if (!publication.capabilities.consistentReads) return blocked("PUBLICATION_UNKNOWN");
  if (!publication.capabilities.humanMerge) return blocked("PUBLICATION_UNSUPPORTED");

  return null;
}

/** Publish only an authorized exact landing; tag and release stages reconcile independently. */
async function landingAncestry(
  input: Parameters<typeof authorizeLanding>[0],
  expectedProposal: Parameters<typeof authorizeLanding>[1],
  ports: ReleasePublicationPorts,
): Promise<ReleaseAncestryEvidence> {
  return {
    sourceToPrevious: await ports.git.isAncestor(
      expectedProposal.source,
      input.landing.previousMain,
    ),
    previousToLanding: await ports.git.isAncestor(input.landing.previousMain, input.landing.sha),
    proposalToLanding: await ports.git.isAncestor(expectedProposal.head, input.landing.sha),
  };
}
function githubReplay(input: ReleasePublicationInput) {
  return input.landing.provider === "github" && input.expectedReleaseId !== undefined;
}
function tagWritable(ports: ReleasePublicationPorts, replay: boolean) {
  return (
    !replay &&
    ports.publication.capabilities.createTag &&
    ports.publication.capabilities.publishRelease
  );
}
export async function publishRelease(
  input: Parameters<typeof authorizeLanding>[0],
  expectedProposal: Parameters<typeof authorizeLanding>[1],
  ports: ReleasePublicationPorts,
  authority: () => Promise<boolean>,
): Promise<ReleasePublicationResult> {
  const failure = publicationReadiness(ports.publication);
  if (failure) return failure;
  let commit: ForgeCommit | null;
  try {
    commit = await ports.git.readCommit(input.landing.sha, input.landing);
  } catch {
    return blocked("LANDING_INVALID", "The exact landing commit could not be read.");
  }

  let ancestry: ReleaseAncestryEvidence;
  try {
    ancestry = await landingAncestry(input, expectedProposal, ports);
  } catch {
    return blocked("LANDING_INVALID", "The landing ancestry could not be verified.");
  }

  const authorization = authorizeLanding(input, expectedProposal, commit, ancestry);
  if (!authorization.ok) return { status: "blocked", blockers: [authorization.blocker] };
  const record: ReleasePublicationRecord = authorization.value;

  const replay = githubReplay(input);
  const tag = await reconcileStage<ReleaseTagRecord>(
    () =>
      ports.publication.observeTag({
        repository: record.repository,
        tag: record.tag,
      }),
    () =>
      ports.publication.createTag({
        repository: record.repository,
        tag: record.tag,
        targetOid: record.targetOid,
        idempotencyKey: publicationIdempotencyKey(record, "tag"),
      }),
    (actual) =>
      matchesTag(
        { repository: record.repository, tag: record.tag, targetOid: record.targetOid },
        actual,
      ),
    {
      write: tagWritable(ports, replay),
      consistentReads: ports.publication.capabilities.consistentReads,
    },
    authority,
  );
  if (!tag.ok) return { status: "blocked", blockers: [tag.blocker] };

  const release = await reconcileStage<VendorReleaseRecord>(
    () =>
      ports.publication.observeRelease({
        repository: record.repository,
        tag: record.tag,
      }),
    () =>
      ports.publication.publishRelease({
        repository: record.repository,
        tag: record.tag,
        name: record.releaseName,
        body: record.notes,
        targetOid: record.targetOid,
        expectedReleaseId: record.expectedReleaseId,
        idempotencyKey: publicationIdempotencyKey(record, "release"),
      }),
    (actual) =>
      matchesRelease(
        {
          repository: record.repository,
          tag: record.tag,
          targetOid: record.targetOid,
          notes: record.notes,
          releaseName: record.releaseName,
          expectedReleaseId: record.expectedReleaseId,
        },
        actual,
      ),
    {
      write: !replay && ports.publication.capabilities.publishRelease,
      consistentReads: ports.publication.capabilities.consistentReads,
    },
    authority,
  );
  if (!release.ok)
    return {
      status: "blocked",
      blockers: [{ ...release.blocker, details: { ...release.blocker.details, tag: tag.value } }],
    };

  return {
    status: "published",
    action: tag.action === "created" || release.action === "created" ? "created" : "existing",
    tag: tag.value,
    release: release.value,
  };
}

/** Prepare the same immutable proposal as M4, then publish only the supplied authorized landing. */
export async function publishPreparedRelease(
  ports: ReleasePublicationUseCasePorts,
  input: ReleasePublicationInput | null,
  enableWrites: boolean,
): Promise<ReleaseProposalResult | ReleasePublicationResult> {
  if (!enableWrites) return blocked("PUBLICATION_WRITES_DISABLED");
  if (input === null) return blocked("LANDING_INVALID", "A publication input is required.");
  const failure = publicationReadiness(ports.publication);
  if (failure) return failure;
  // Replay plans against the pre-release snapshot. Only the exact landing tag can be
  // excluded here. The publication stage independently requires both native records.
  const replay = githubReplay(input);
  const generated = await generateHostedProposal(
    replay
      ? {
          ...ports,
          git: {
            ...ports.git,
            readSnapshot: async () => {
              const snapshot = await ports.git.readSnapshot();
              if (!snapshot.ok) return snapshot;
              return {
                ...snapshot,
                tags: snapshot.tags.filter(
                  (tag) =>
                    tag.name !== "v" + input.proposal.version ||
                    tag.commitSha !== input.landing.sha,
                ),
              };
            },
          },
        }
      : ports,
  );
  if (!generated.ok) return generated.result;
  const { prepared } = generated;

  let expectedProposal: ImmutableProposalRecord;
  try {
    expectedProposal = makeImmutableProposal(
      generated.manifest,
      prepared.plan,
      releaseConfigDigest(prepared.config),
    );
  } catch {
    return blocked("LANDING_INVALID", "The immutable proposal could not be reconstructed.");
  }
  if (!proposalContentEquals(input.proposal, expectedProposal))
    return blocked("LANDING_CONFLICT", "The supplied proposal differs from the reviewed plan.");

  const authority = async (): Promise<boolean> => {
    const snapshot = await ports.git.readSnapshot();
    if (
      !snapshot.ok ||
      snapshot.branch !== prepared.plan.releaseBranch ||
      snapshot.headSha === null
    )
      return false;
    if (snapshot.headSha !== expectedProposal.source) return false;
    const protectedHead = await ports.authority.readProtectedHead(expectedProposal.repository);
    if (protectedHead === null) return false;
    const range = await ports.git.readFirstParentRange(expectedProposal.source, protectedHead);
    if (range?.[0] !== input.landing.sha || range.at(-1) !== protectedHead) return false;
    return ports.authority.check({
      repository: input.landing.repository,
      landingSha: input.landing.sha,
      previousMain: input.landing.previousMain,
      protectedHead,
      evidence: input,
    });
  };
  return publishRelease(
    input,
    expectedProposal,
    { git: ports.publicationGit, publication: ports.publication },
    authority,
  );
}
