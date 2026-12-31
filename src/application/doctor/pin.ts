import type { BlockerCode, PinReport } from "../../domain/doctor/model.ts";
import {
  type SourceReference,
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

  return verifyReference(ports, evidence, forgeSupported, reference);
}

function pinFailure(reason: string): BlockerCode {
  return reason === "unauthenticated" ? "PIN_AUTH_MISSING" : "PIN_UNAVAILABLE";
}

async function verifyReference(
  ports: DoctorPorts,
  evidence: SourceEvidence,
  forgeSupported: boolean,
  reference: SourceReference,
): Promise<PinCollection> {
  const lockPresent = evidence.lock !== null;
  const lock = validateSourceLock(evidence.lock, reference.repository, reference.commitSha);
  const blockers: BlockerCode[] = [];
  let lockConsistent = lock.consistent;
  if (!lockConsistent) blockers.push("PIN_LOCK_MISMATCH");
  const report = (reachable: boolean, status?: PinReport["status"]) => ({
    pin: selectedPinReport(reference, lockPresent, lockConsistent, reachable, status),
    blockers,
  });
  if (!forgeSupported) {
    blockers.push("PIN_UNREACHABLE");
    return report(false);
  }
  const probe = await ports.forge.commitExists(reference.repository, reference.commitSha);
  if (!probe.ok) {
    blockers.push(pinFailure(probe.reason));
    return report(false, "unverified");
  }
  if (probe.value === "missing") {
    blockers.push("PIN_UNREACHABLE");
    return report(false);
  }
  // Independently verify the lock's tree against the pinned provider commit.
  const tree = await ports.forge.commitTree(reference.repository, reference.commitSha);
  if (!tree.ok) {
    blockers.push(pinFailure(tree.reason));
    return report(true, "unverified");
  }
  if (lock.tree !== null && tree.value !== lock.tree && lockConsistent) {
    lockConsistent = false;
    blockers.push("PIN_LOCK_MISMATCH");
  }
  return report(true);
}
