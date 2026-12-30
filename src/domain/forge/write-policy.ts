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

/** Pure capability policy; no provider adapter or writer request is executed here. */
export function decideForgeWrite(
  capabilities: ForgeCapabilities,
  request: ForgeWriteRequest,
): ForgeOperationDecision {
  if (!repositoryPattern.test(request.repository) || /[\r\n]/u.test(request.repository))
    return invalidRequest();
  switch (request.operation) {
    case "create-draft": {
      if (!capabilities.createDraft) return unsupported();
      if (request.releaseBranch !== "main" || request.proposalBranch !== "release/next")
        return scopeMismatch();
      if (
        request.baseSha === undefined ||
        request.headSha === undefined ||
        !isFullGitObjectId(request.baseSha) ||
        !isFullGitObjectId(request.headSha) ||
        gitObjectFormat(request.baseSha) !== gitObjectFormat(request.headSha) ||
        request.draft !== true
      )
        return invalidRequest();
      return { allowed: true, reason: null };
    }
    case "publish-release": {
      if (!capabilities.publishRelease) return unsupported();
      if (
        request.tag === undefined ||
        !request.tag.startsWith("v") ||
        parseStableVersion(request.tag.slice(1)) === null ||
        request.targetOid === undefined ||
        !isFullGitObjectId(request.targetOid) ||
        request.releaseId === undefined ||
        request.releaseId.length === 0 ||
        request.releaseId.trim() !== request.releaseId
      )
        return scopeMismatch();
      return { allowed: true, reason: null };
    }
    case "edit-pull-request":
    case "close-pull-request":
    case "namespace-operation":
      // The release writer deliberately exposes no PR-edit, close, or namespace mutation.
      return unsupported();
    default:
      return unsupported();
  }
}

/** Decide a CAS transition from an observed ref; this function never performs a write. */
export function decideForgeCas(
  capabilities: ForgeCapabilities,
  request: ForgeCasRequest,
  observation: ForgeCasObservation,
): ForgeCasDecision {
  if (
    !repositoryPattern.test(request.repository) ||
    /[\r\n]/u.test(request.repository) ||
    request.ref.length === 0 ||
    !isFullGitObjectId(request.expectedSha) ||
    !isFullGitObjectId(request.nextSha) ||
    gitObjectFormat(request.expectedSha) !== gitObjectFormat(request.nextSha)
  )
    return { allowed: false, reason: "invalid-request" };

  switch (request.operation) {
    case "create-draft":
      if (!capabilities.createDraft) return { allowed: false, reason: "unsupported" };
      if (request.ref !== "release/next") return { allowed: false, reason: "scope-mismatch" };
      break;
    case "publish-release":
      if (!capabilities.publishRelease) return { allowed: false, reason: "unsupported" };
      if (!request.ref.startsWith("v") || parseStableVersion(request.ref.slice(1)) === null)
        return { allowed: false, reason: "scope-mismatch" };
      break;
    case "edit-pull-request":
    case "close-pull-request":
    case "namespace-operation":
      return { allowed: false, reason: "unsupported" };
    default:
      return { allowed: false, reason: "unsupported" };
  }

  if (observation.repository !== request.repository || observation.ref !== request.ref)
    return { allowed: false, reason: "scope-mismatch" };
  if (
    !isFullGitObjectId(observation.sha) ||
    gitObjectFormat(observation.sha) !== gitObjectFormat(request.expectedSha)
  )
    return { allowed: false, reason: "invalid-request" };
  if (observation.sha !== request.expectedSha) return { allowed: false, reason: "stale" };
  return { allowed: true, reason: null };
}
