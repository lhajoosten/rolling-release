import { gitObjectFormat, isFullGitObjectId } from "../git/object-id.ts";
import { parseStableVersion } from "../release-plan/planner.ts";
import type {
  ForgeCapabilities,
  ForgeCasDecision,
  ForgeCasObservation,
  ForgeCasRequest,
  ForgeOperationDecision,
  ForgeWriteRequest,
} from "./model.ts";

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

function unsupported(): ForgeOperationDecision {
  return { allowed: false, reason: "unsupported" };
}

function invalidRequest(): ForgeOperationDecision {
  return { allowed: false, reason: "invalid-request" };
}

function scopeMismatch(): ForgeOperationDecision {
  return { allowed: false, reason: "scope-mismatch" };
}

function validRepository(repository: string): boolean {
  return repositoryPattern.test(repository) && !/[\r\n]/u.test(repository);
}

function compatibleObjects(left: unknown, right: unknown): boolean {
  return (
    isFullGitObjectId(left) &&
    isFullGitObjectId(right) &&
    gitObjectFormat(left) === gitObjectFormat(right)
  );
}

function stableTag(tag: string | undefined): boolean {
  return tag !== undefined && tag.startsWith("v") && parseStableVersion(tag.slice(1)) !== null;
}

function validReleaseIdentity(request: ForgeWriteRequest): boolean {
  const id = request.releaseId;
  return (
    stableTag(request.tag) &&
    isFullGitObjectId(request.targetOid) &&
    id !== undefined &&
    id.length > 0 &&
    id.trim() === id
  );
}

function draftDecision(request: ForgeWriteRequest): ForgeOperationDecision {
  if (request.releaseBranch !== "main" || request.proposalBranch !== "release/next")
    return scopeMismatch();
  if (request.draft !== true || !compatibleObjects(request.baseSha, request.headSha))
    return invalidRequest();
  return { allowed: true, reason: null };
}

/** Pure capability policy. No provider request is executed here. */
export function decideForgeWrite(
  capabilities: ForgeCapabilities,
  request: ForgeWriteRequest,
): ForgeOperationDecision {
  if (!validRepository(request.repository)) return invalidRequest();
  switch (request.operation) {
    case "create-draft":
      return capabilities.createDraft ? draftDecision(request) : unsupported();
    case "publish-release":
      if (!capabilities.publishRelease) return unsupported();
      return validReleaseIdentity(request) ? { allowed: true, reason: null } : scopeMismatch();
    default:
      return unsupported();
  }
}

function checkRefScope(
  capabilities: ForgeCapabilities,
  request: ForgeCasRequest,
): ForgeOperationDecision | null {
  switch (request.operation) {
    case "create-draft":
      if (!capabilities.createDraft) return unsupported();
      return request.ref === "release/next" ? null : scopeMismatch();
    case "publish-release":
      if (!capabilities.publishRelease) return unsupported();
      return stableTag(request.ref) ? null : scopeMismatch();
    default:
      return unsupported();
  }
}

/** Compare an observed ref only after checking both capability and scope. */
export function decideForgeCas(
  capabilities: ForgeCapabilities,
  request: ForgeCasRequest,
  observation: ForgeCasObservation,
): ForgeCasDecision {
  if (
    !validRepository(request.repository) ||
    request.ref.length === 0 ||
    !compatibleObjects(request.expectedSha, request.nextSha)
  )
    return invalidRequest();
  const denied = checkRefScope(capabilities, request);
  if (denied) return denied;
  if (observation.repository !== request.repository || observation.ref !== request.ref)
    return scopeMismatch();
  if (!compatibleObjects(observation.sha, request.expectedSha)) return invalidRequest();
  if (observation.sha !== request.expectedSha) return { allowed: false, reason: "stale" };
  return { allowed: true, reason: null };
}
