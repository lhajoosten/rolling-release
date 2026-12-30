import type { BlockerCode, PinReport } from "../../domain/doctor/model.ts";
import {
  ambiguousPinReport,
  missingPinReport,
  runtimeReferences,
  selectedPinReport,
  sourceReferences,
  uniqueSourceReferences,
  validateSourceLock,
} from "../../domain/doctor/pin.ts";
import type { DoctorPorts, SourceEvidence } from "../../ports/doctor.ts";

export interface PinCollection {
  readonly pin: PinReport;
  readonly blockers: readonly BlockerCode[];
}

export async function collectPin(
  ports: DoctorPorts,
  evidence: SourceEvidence,
  forgeSupported: boolean,
): Promise<PinCollection> {
  const lockPresent = evidence.lock !== null;
  const references = sourceReferences(evidence.workflows);
  if (references.length === 0) {
    return { pin: missingPinReport(lockPresent), blockers: ["PIN_MISSING"] };
  }
  const unique = uniqueSourceReferences(references);
  const reference = unique[0];
  if (unique.length !== 1 || reference === undefined) {
    return { pin: ambiguousPinReport(lockPresent), blockers: ["PIN_AMBIGUOUS"] };
  }

  const workflow = evidence.workflows.find(
    (candidate) => candidate.path === reference.workflowPath,
  );
  const runtimeMismatches = workflow
    ? runtimeReferences(workflow).filter((commitSha) => commitSha !== reference.commitSha)
    : [reference.commitSha];
  if (runtimeMismatches.length > 0)
    return {
      pin: selectedPinReport(reference, lockPresent, true, true, "unverified"),
      blockers: ["PIN_RUNTIME_MISMATCH"],
    };

  const lock = validateSourceLock(evidence.lock, reference.repository, reference.commitSha);
  const blockers: BlockerCode[] = lock.consistent ? [] : ["PIN_LOCK_MISMATCH"];
  let reachable = false;
  let status: PinReport["status"] | undefined;
  if (forgeSupported) {
    const probe = await ports.forge.commitExists(reference.repository, reference.commitSha);
    if (probe.ok && probe.value === "exists") reachable = true;
    else if (!probe.ok && probe.reason === "unauthenticated") {
      status = "unverified";
      blockers.push("PIN_AUTH_MISSING");
    } else if (!probe.ok) {
      status = "unverified";
      blockers.push("PIN_UNAVAILABLE");
    } else blockers.push("PIN_UNREACHABLE");
  } else blockers.push("PIN_UNREACHABLE");
  return {
    pin: selectedPinReport(reference, lockPresent, lock.consistent, reachable, status),
    blockers,
  };
}
