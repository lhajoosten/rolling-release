import type { BlockerCode, PinReport } from "../../domain/doctor/model.ts";
import {
  ambiguousPinReport,
  consistentSourceLock,
  missingPinReport,
  selectedPinReport,
  sourceReferences,
  uniqueSourceReferences,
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

  const lockConsistent = consistentSourceLock(
    evidence.lock,
    reference.repository,
    reference.commitSha,
  );
  const blockers: BlockerCode[] = lockConsistent ? [] : ["PIN_LOCK_MISMATCH"];
  let reachable = false;
  if (forgeSupported) {
    const probe = await ports.forge.commitExists(reference.commitSha);
    reachable = probe.ok && probe.value === "exists";
  }
  if (!reachable) blockers.push("PIN_UNREACHABLE");
  return {
    pin: selectedPinReport(reference, lockPresent, lockConsistent, reachable),
    blockers,
  };
}
