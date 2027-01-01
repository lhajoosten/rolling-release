import { createHash } from "node:crypto";

import type { ForgeCommit } from "../forge/model.ts";
import { gitObjectFormat, isFullGitObjectId } from "../git/object-id.ts";
import type { ImmutableProposalRecord } from "../proposal/lifecycle.ts";
import { proposalContentEquals } from "../proposal/lifecycle.ts";
import { canonicalJson, isValidAuthor, parseStableVersion } from "../release-plan/planner.ts";

export type ReleaseMergeMethod = "merge" | "squash";

export interface GitHubUserIdentity {
  readonly id: number;
  readonly login: string;
  readonly type: "Bot";
}

export interface GitHubCommitAuthorIdentity extends GitHubUserIdentity {
  readonly name: string;
  readonly email: string;
}

export interface GitHubSquashEvidence {
  readonly pullRequestNumber: number;
  readonly squashMessage: string;
  readonly pullRequestAuthor: GitHubUserIdentity;
  readonly commitAuthor: GitHubCommitAuthorIdentity;
  readonly hasCurrentHeadChangesRequested: boolean;
}

interface ReleaseLandingBase {
  readonly repository: string;
  readonly base: "main";
  readonly head: string;
  readonly sha: string;
  readonly tree: string;
  readonly parents: readonly string[];
  readonly subject: string;
  readonly body: string | null;
  readonly mergeMethod: ReleaseMergeMethod;
  readonly previousMain: string;
  readonly merger: string;
  readonly author: string;
  readonly gitAuthor: { readonly name: string; readonly email: string };
  readonly humanMerge: boolean;
  readonly requiredChecks: readonly string[];
  readonly checks: readonly string[];
  readonly requiredApprovals: number;
  readonly approvals: readonly { readonly sha: string; readonly actor: string }[];
  readonly dismissedApprovals: boolean;
}

export type ReleaseLandingEvidence = ReleaseLandingBase &
  (
    | { readonly provider: "github"; readonly github: GitHubSquashEvidence }
    | { readonly provider: "azure-devops" | "source" }
  );

export const rollingReleaseApp = {
  id: 356902848,
  login: "rolling-release-log[bot]",
  name: "rolling-release-log[bot]",
  email: "356902848+rolling-release-log[bot]@users.noreply.github.com",
} as const;

export function isVerifiedGitHubSquashMessage(
  message: string,
  title: string,
  pullRequestNumber: number,
): boolean {
  if (!title || !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber <= 0) return false;
  const normalized = message.replaceAll("\r\n", "\n");
  const withoutFinalNewline = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return (
    withoutFinalNewline ===
    `${title} (#${pullRequestNumber})\n\nCo-authored-by: ${rollingReleaseApp.login} <${rollingReleaseApp.email}>`
  );
}

export function isVerifiedGitHubAppIdentity(
  pullRequestAuthor: GitHubUserIdentity,
  commitAuthor: GitHubCommitAuthorIdentity,
): boolean {
  return (
    pullRequestAuthor.id === rollingReleaseApp.id &&
    pullRequestAuthor.login === rollingReleaseApp.login &&
    pullRequestAuthor.type === "Bot" &&
    commitAuthor.id === rollingReleaseApp.id &&
    commitAuthor.login === rollingReleaseApp.login &&
    commitAuthor.type === "Bot" &&
    commitAuthor.name === rollingReleaseApp.name &&
    commitAuthor.email === rollingReleaseApp.email
  );
}

export interface ReleasePublicationInput {
  readonly proposal: ImmutableProposalRecord;
  readonly landing: ReleaseLandingEvidence;
  readonly expectedReleaseId?: string | undefined;
}

export interface ReleasePublicationRecord {
  readonly schema: 1;
  readonly id: string;
  readonly repository: string;
  readonly proposalId: string;
  readonly tag: string;
  readonly targetOid: string;
  readonly notes: string;
  readonly releaseName: string;
  readonly expectedReleaseId: string | null;
  readonly landingSha: string;
  readonly landingTree: string;
  readonly mergeMethod: ReleaseMergeMethod;
}

export interface ReleaseTagIdentity {
  readonly repository: string;
  readonly tag: string;
  readonly targetOid: string;
}

export interface ReleaseReleaseIdentity {
  readonly repository: string;
  readonly tag: string;
  readonly targetOid: string;
  readonly notes: string;
  readonly releaseName: string;
  readonly expectedReleaseId: string | null;
}

export interface ReleaseTagRecord {
  readonly repository: string;
  readonly tag: string;
  readonly objectSha: string;
  readonly commitSha: string;
  readonly peeled: boolean;
}

export interface VendorReleaseRecord {
  readonly id: string;
  readonly repository: string;
  readonly tag: string;
  readonly name: string;
  readonly body: string;
  readonly targetOid: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly latest: boolean;
}

export type PublicationObservation<T> =
  | { readonly state: "absent" }
  | { readonly state: "present"; readonly value: T }
  | { readonly state: "unknown"; readonly detail?: string };

export interface PublicationStageCapabilities {
  readonly write: boolean;
  readonly consistentReads: boolean;
}

export interface ReleasePublicationCapabilities {
  readonly createTag: boolean;
  readonly publishRelease: boolean;
  readonly immutableTags: boolean;
  readonly consistentReads: boolean;
  readonly humanMerge: boolean;
}

export const RELEASE_PUBLICATION_BLOCKER_DEFINITIONS = {
  PUBLICATION_WRITES_DISABLED: {
    message: "Release publication requires explicit protected enablement.",
    retryable: false,
    safeAction:
      "Use read-only planning/proposal commands or explicitly enable a qualified publisher.",
  },
  PUBLICATION_UNSUPPORTED: {
    message: "The provider has not proven immutable tag and release publication.",
    retryable: false,
    safeAction: "Keep publication disabled until the exact native guarantees are qualified.",
  },
  LANDING_INVALID: {
    message: "The release landing or its Git corroboration is missing or malformed.",
    retryable: false,
    safeAction: "Provide the exact native merge receipt and complete Git objects; do not publish.",
  },
  LANDING_CONFLICT: {
    message: "The landing contradicts the reviewed proposal or effective merge policy.",
    retryable: false,
    safeAction: "Require an owner-reviewed corrective proposal; preserve all existing refs.",
  },
  LANDING_STALE: {
    message: "The landing ancestry or authorization is stale.",
    retryable: false,
    safeAction: "Replan from the exact current landing; never retag or rewrite history.",
  },
  PUBLICATION_CONFLICT: {
    message: "An existing tag or release contradicts the original publication identity.",
    retryable: false,
    safeAction: "Stop without moving, deleting or overwriting the artifact.",
  },
  PUBLICATION_UNKNOWN: {
    message: "The authoritative publication state could not be observed completely.",
    retryable: true,
    safeAction: "Repeat the identical read-only observation with the original identity.",
  },
  PUBLICATION_WRITE_UNVERIFIED: {
    message: "A publication write response was lost and remains unverified.",
    retryable: true,
    safeAction: "Read back the exact artifact before repeating the original operation.",
  },
  PUBLICATION_WRITE_DENIED: {
    message: "The provider denied a publication mutation.",
    retryable: false,
    safeAction: "Review effective permissions without substituting credentials.",
  },
  PUBLICATION_WRITE_FAILED: {
    message: "The provider did not verify the requested publication transition.",
    retryable: true,
    safeAction: "Reobserve the exact artifact before any further action.",
  },
} as const;

export type ReleasePublicationBlockerCode = keyof typeof RELEASE_PUBLICATION_BLOCKER_DEFINITIONS;

export interface ReleasePublicationBlockerDetails {
  readonly tag?: ReleaseTagRecord;
  readonly release?: VendorReleaseRecord;
  readonly detail?: string;
}

export interface ReleasePublicationBlocker {
  readonly code: ReleasePublicationBlockerCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly safeAction: string;
  readonly details?: ReleasePublicationBlockerDetails;
}

export function makeReleasePublicationBlocker(
  code: ReleasePublicationBlockerCode,
  details?: ReleasePublicationBlockerDetails,
): ReleasePublicationBlocker {
  const definition = RELEASE_PUBLICATION_BLOCKER_DEFINITIONS[code];
  return {
    code,
    message: definition.message,
    retryable: definition.retryable,
    safeAction: definition.safeAction,
    ...(details === undefined ? {} : { details }),
  };
}

export interface PublishedReleasePublication {
  readonly status: "published";
  readonly action: "created" | "existing";
  readonly tag: ReleaseTagRecord;
  readonly release: VendorReleaseRecord;
}

export interface BlockedReleasePublication {
  readonly status: "blocked";
  readonly blockers: readonly ReleasePublicationBlocker[];
}

export type ReleasePublicationResult = PublishedReleasePublication | BlockedReleasePublication;

export type LandingAuthorization =
  | { readonly ok: true; readonly value: ReleasePublicationRecord }
  | { readonly ok: false; readonly blocker: ReleasePublicationBlocker };

export interface ReleaseAncestryEvidence {
  readonly sourceToPrevious: boolean;
  readonly previousToLanding: boolean;
  readonly proposalToLanding: boolean;
}

export type PublicationReconciliation<T> =
  | { readonly action: "noop"; readonly value: T }
  | { readonly action: "write" }
  | { readonly action: "blocked"; readonly blocker: ReleasePublicationBlocker };

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

function blocked(code: ReleasePublicationBlockerCode, detail: string): LandingAuthorization {
  return {
    ok: false,
    blocker: makeReleasePublicationBlocker(code, { detail }),
  };
}

function sameOids(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function landingShape(
  landing: ReleaseLandingEvidence,
  expectedProposal: ImmutableProposalRecord,
): LandingAuthorization | null {
  const oids = [landing.sha, landing.head, landing.tree, landing.previousMain, ...landing.parents];
  if (
    oids.some(
      (oid) => !isFullGitObjectId(oid) || gitObjectFormat(oid) !== expectedProposal.objectFormat,
    )
  )
    return blocked(
      "LANDING_INVALID",
      "The landing contains malformed or mixed-format Git identities.",
    );

  return null;
}

function landingMetadata(
  landing: ReleaseLandingEvidence,
  expectedProposal: ImmutableProposalRecord,
): LandingAuthorization | null {
  if (
    landing.repository !== expectedProposal.repository ||
    landing.base !== "main" ||
    landing.head !== expectedProposal.head ||
    landing.tree !== expectedProposal.tree ||
    landing.subject !== expectedProposal.title ||
    landing.body !== null ||
    (landing.mergeMethod !== "merge" && landing.mergeMethod !== "squash")
  )
    return blocked("LANDING_CONFLICT", "The landing metadata contradicts the reviewed proposal.");

  return githubMetadata(landing, expectedProposal);
}
function githubMetadata(
  landing: ReleaseLandingEvidence,
  expectedProposal: ImmutableProposalRecord,
): LandingAuthorization | null {
  if (
    landing.provider === "github" &&
    (landing.mergeMethod !== "squash" ||
      landing.github.commitAuthor.name !== landing.gitAuthor.name ||
      landing.github.commitAuthor.email !== landing.gitAuthor.email ||
      landing.github.hasCurrentHeadChangesRequested ||
      landing.author !== landing.github.commitAuthor.login ||
      !isVerifiedGitHubAppIdentity(landing.github.pullRequestAuthor, landing.github.commitAuthor) ||
      !isVerifiedGitHubSquashMessage(
        landing.github.squashMessage,
        expectedProposal.title,
        landing.github.pullRequestNumber,
      ))
  )
    return blocked("LANDING_CONFLICT", "The native GitHub squash or App attribution is invalid.");

  return null;
}

function landingParents(
  landing: ReleaseLandingEvidence,
  expectedProposal: ImmutableProposalRecord,
): LandingAuthorization | null {
  let expectedParents: readonly string[];
  if (landing.mergeMethod === "merge")
    expectedParents = [landing.previousMain, expectedProposal.head];
  else expectedParents = [landing.previousMain];
  if (!sameOids(landing.parents, expectedParents))
    return blocked(
      "LANDING_CONFLICT",
      "The ordered landing parents do not match the merge method.",
    );

  return null;
}

function landingAuthor(landing: ReleaseLandingEvidence): LandingAuthorization | null {
  if (
    !landing.humanMerge ||
    !validApprovalActor(landing.merger) ||
    !Number.isSafeInteger(landing.requiredApprovals) ||
    landing.requiredApprovals < 0
  )
    return blocked("LANDING_CONFLICT", "The merge is not an authorized human merge.");
  if (
    !isValidAuthor(landing.author) ||
    landing.gitAuthor.name.length === 0 ||
    landing.gitAuthor.email.length === 0
  )
    return blocked("LANDING_CONFLICT", "The landing author attribution is invalid.");

  return null;
}

export function validApprovalActor(actor: string): boolean {
  return (
    actor.length > 0 &&
    actor.trim() === actor &&
    !/\[(?:app|bot)\]$/iu.test(actor) &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(actor)
  );
}

function landingChecks(
  landing: ReleaseLandingEvidence,
  expectedProposal: ImmutableProposalRecord,
): LandingAuthorization | null {
  if (landing.requiredChecks.some((check) => !landing.checks.includes(check)))
    return blocked("LANDING_CONFLICT", "A required check is missing or not passed.");
  if (landing.requiredApprovals > 0) {
    if (
      landing.dismissedApprovals ||
      landing.approvals.some(
        (approval) => approval.sha !== expectedProposal.head || !validApprovalActor(approval.actor),
      ) ||
      new Set(landing.approvals.map((approval) => approval.actor.toLowerCase())).size <
        landing.requiredApprovals
    )
      return blocked("LANDING_CONFLICT", "Current-head required approval is missing or stale.");
  }

  return null;
}

function landingCommit(
  landing: ReleaseLandingEvidence,
  corroborated: ForgeCommit | null,
): LandingAuthorization | null {
  if (corroborated === null)
    return blocked("LANDING_INVALID", "The exact landing commit is unavailable locally.");
  if (
    corroborated.repository !== landing.repository ||
    corroborated.sha !== landing.sha ||
    corroborated.tree !== landing.tree ||
    !sameOids(corroborated.parents, landing.parents) ||
    corroborated.subject !== landing.subject ||
    corroborated.authorName !== landing.gitAuthor.name ||
    corroborated.authorEmail !== landing.gitAuthor.email
  )
    return blocked("LANDING_CONFLICT", "The Git commit contradicts the native landing evidence.");

  return null;
}

function landingAncestry(
  landing: ReleaseLandingEvidence,
  expectedProposal: ImmutableProposalRecord,
  ancestry: ReleaseAncestryEvidence,
): LandingAuthorization | null {
  if (
    landing.previousMain !== expectedProposal.source ||
    !ancestry.sourceToPrevious ||
    !ancestry.previousToLanding
  )
    return blocked("LANDING_STALE", "The source/previous-main ancestry is not exact.");
  if (landing.mergeMethod === "merge" && !ancestry.proposalToLanding)
    return blocked(
      "LANDING_STALE",
      "The reviewed proposal head is not an ancestor of the landing.",
    );

  return null;
}

function validateLanding(
  landing: ReleaseLandingEvidence,
  expectedProposal: ImmutableProposalRecord,
  corroborated: ForgeCommit | null,
  ancestry: ReleaseAncestryEvidence,
): LandingAuthorization | null {
  const invalid =
    landingShape(landing, expectedProposal) ??
    landingMetadata(landing, expectedProposal) ??
    landingParents(landing, expectedProposal) ??
    landingAuthor(landing) ??
    landingChecks(landing, expectedProposal) ??
    landingCommit(landing, corroborated) ??
    landingAncestry(landing, expectedProposal, ancestry);
  if (invalid) return invalid;

  return null;
}

export function authorizeLanding(
  input: ReleasePublicationInput,
  expectedProposal: ImmutableProposalRecord,
  corroborated: ForgeCommit | null,
  ancestry: ReleaseAncestryEvidence,
): LandingAuthorization {
  const landing = input.landing;
  if (!proposalContentEquals(input.proposal, expectedProposal))
    return blocked("LANDING_CONFLICT", "The supplied proposal differs from the reviewed proposal.");
  if (input.proposal.state !== "open" && input.proposal.state !== "ready")
    return blocked("LANDING_CONFLICT", "The proposal is not an open or ready reviewable head.");
  if (parseStableVersion(expectedProposal.version) === null)
    return blocked("LANDING_INVALID", "The proposal version is not a stable semantic version.");
  const invalid = validateLanding(landing, expectedProposal, corroborated, ancestry);
  if (invalid) return invalid;
  if (
    input.expectedReleaseId !== undefined &&
    (input.expectedReleaseId.length === 0 ||
      input.expectedReleaseId.trim() !== input.expectedReleaseId)
  )
    return blocked(
      "LANDING_INVALID",
      "The expected release ID is empty or has surrounding whitespace.",
    );

  const tag = `v${expectedProposal.version}`;
  const value: ReleasePublicationRecord = {
    schema: 1,
    id: "",
    repository: expectedProposal.repository,
    proposalId: expectedProposal.id,
    tag,
    targetOid: landing.sha,
    notes: expectedProposal.body,
    releaseName: tag,
    expectedReleaseId: input.expectedReleaseId ?? null,
    landingSha: landing.sha,
    landingTree: landing.tree,
    mergeMethod: landing.mergeMethod,
  };
  return { ok: true, value: { ...value, id: releasePublicationId(value) } };
}

export function releasePublicationId(value: ReleasePublicationRecord): string {
  return digest({
    proposalId: value.proposalId,
    landingSha: value.landingSha,
    tag: value.tag,
    notes: value.notes,
    mergeMethod: value.mergeMethod,
  });
}

export function publicationIdempotencyKey(
  record: ReleasePublicationRecord,
  stage: "tag" | "release",
): string {
  return digest({
    repository: record.repository,
    proposalId: record.proposalId,
    tag: record.tag,
    targetOid: record.targetOid,
    notes: record.notes,
    stage,
  });
}

export function matchesTag(identity: ReleaseTagIdentity, actual: ReleaseTagRecord): boolean {
  return (
    actual.repository === identity.repository &&
    actual.tag === identity.tag &&
    actual.commitSha === identity.targetOid &&
    actual.peeled &&
    isFullGitObjectId(actual.objectSha) &&
    isFullGitObjectId(actual.commitSha) &&
    gitObjectFormat(actual.objectSha) === gitObjectFormat(actual.commitSha)
  );
}

function validReleaseId(id: string, expected: string | null) {
  return id.length > 0 && id.trim() === id && (expected === null || id === expected);
}
export function matchesRelease(
  identity: ReleaseReleaseIdentity,
  actual: VendorReleaseRecord,
): boolean {
  return (
    actual.repository === identity.repository &&
    actual.tag === identity.tag &&
    actual.name === identity.releaseName &&
    actual.body === identity.notes &&
    actual.targetOid === identity.targetOid &&
    !actual.draft &&
    !actual.prerelease &&
    !actual.latest &&
    validReleaseId(actual.id, identity.expectedReleaseId)
  );
}

export function reconcilePublicationObservation<T>(
  observation: PublicationObservation<T>,
  matches: (actual: T) => boolean,
  capabilities: PublicationStageCapabilities,
): PublicationReconciliation<T> {
  if (observation.state === "unknown") {
    const details = observation.detail === undefined ? undefined : { detail: observation.detail };
    return {
      action: "blocked",
      blocker: makeReleasePublicationBlocker("PUBLICATION_UNKNOWN", details),
    };
  }
  if (observation.state === "present") {
    if (!matches(observation.value))
      return {
        action: "blocked",
        blocker: makeReleasePublicationBlocker("PUBLICATION_CONFLICT", {
          detail: "The existing artifact contradicts the original publication identity.",
        }),
      };
    return { action: "noop", value: observation.value };
  }
  if (!capabilities.write)
    return {
      action: "blocked",
      blocker: makeReleasePublicationBlocker("PUBLICATION_UNSUPPORTED"),
    };
  if (!capabilities.consistentReads)
    return {
      action: "blocked",
      blocker: makeReleasePublicationBlocker("PUBLICATION_UNKNOWN"),
    };
  return { action: "write" };
}
