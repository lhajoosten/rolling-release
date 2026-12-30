import { parseTrust } from "../domain/doctor/policy.ts";
import type { CiIdentityObservation } from "../domain/doctor/model.ts";
import type { CiPort } from "../ports/doctor.ts";

function nonEmpty(value: string | undefined): string | null {
  return value !== undefined && value.length > 0 ? value : null;
}

export function readCiIdentity(environment: NodeJS.ProcessEnv): CiIdentityObservation {
  const repository = nonEmpty(environment.TSS_REPO);
  const jobId = nonEmpty(environment.TANSTACK_SOURCE_JOB_ID);
  const credentialPresent = Boolean(environment.TSS_TOKEN);
  const detected = repository !== null && jobId !== null && credentialPresent;
  const actor =
    nonEmpty(environment.TSS_ACTOR) ??
    nonEmpty(environment.TANSTACK_SOURCE_ACTOR) ??
    nonEmpty(environment.ROLLING_RELEASE_SOURCE_CONTEXT_ACTOR);
  if (!detected) {
    return {
      kind: "local",
      detected: false,
      actor: null,
      repository: null,
      ref: null,
      trust: "unknown",
      credentialPresent: false,
    };
  }
  return {
    kind: "source",
    detected: true,
    actor,
    repository,
    ref: nonEmpty(environment.ROLLING_RELEASE_SOURCE_CONTEXT_REF),
    trust: parseTrust(environment.ROLLING_RELEASE_SOURCE_CONTEXT_TRUST),
    credentialPresent: true,
  };
}

export function createCiPort(environment: NodeJS.ProcessEnv = process.env): CiPort {
  return {
    readIdentity: () => readCiIdentity(environment),
  };
}
