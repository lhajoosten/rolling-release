import { parseTrust } from "../domain/doctor/policy.ts";
import type { CiIdentityObservation } from "../domain/doctor/model.ts";
import type { CiPort } from "../ports/doctor.ts";

function nonEmpty(value: string | undefined): string | null {
  return value !== undefined && value.length > 0 ? value : null;
}

const localObservation: CiIdentityObservation = {
  kind: "local",
  detected: false,
  actor: null,
  repository: null,
  sourceRepository: null,
  jobId: null,
  ref: null,
  sourceRef: null,
  event: null,
  sourceRevision: null,
  contextRevision: null,
  trust: "unknown",
  protectedInvocation: false,
  credentialPresent: false,
};

export function readCiIdentity(environment: NodeJS.ProcessEnv): CiIdentityObservation {
  const repository = nonEmpty(environment.TSS_REPO);
  const sourceRepository = nonEmpty(environment.TANSTACK_SOURCE_REPOSITORY);
  const jobId = nonEmpty(environment.TANSTACK_SOURCE_JOB_ID);
  const sha = nonEmpty(environment.TANSTACK_SOURCE_SHA);
  const sourceRef = nonEmpty(environment.TANSTACK_SOURCE_REF);
  const credentialPresent = Boolean(nonEmpty(environment.TSS_TOKEN));
  if (
    repository === null ||
    sourceRepository === null ||
    jobId === null ||
    sha === null ||
    sourceRef === null
  )
    return localObservation;

  return {
    kind: "source",
    detected: true,
    actor:
      nonEmpty(environment.TSS_ACTOR) ??
      nonEmpty(environment.TANSTACK_SOURCE_ACTOR) ??
      nonEmpty(environment.ROLLING_RELEASE_SOURCE_CONTEXT_ACTOR),
    repository,
    sourceRepository,
    jobId,
    ref: nonEmpty(environment.ROLLING_RELEASE_SOURCE_CONTEXT_REF),
    sourceRef,
    event: nonEmpty(environment.TANSTACK_SOURCE_EVENT),
    sourceRevision: sha,
    contextRevision: sha,
    trust: parseTrust(environment.ROLLING_RELEASE_SOURCE_CONTEXT_TRUST),
    protectedInvocation: environment.ROLLING_RELEASE_SOURCE_CONTEXT_PROTECTED_INVOCATION === "true",
    credentialPresent,
  };
}

export function createCiPort(environment: NodeJS.ProcessEnv = process.env): CiPort {
  return {
    readIdentity: () => readCiIdentity(environment),
  };
}
