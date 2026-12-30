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
  const blockers: BlockerCode[] = [];
  let lockConsistent = lock.consistent;
  if (!lockConsistent) blockers.push("PIN_LOCK_MISMATCH");
  let reachable = false;
  let status: PinReport["status"] | undefined;

  if (!forgeSupported) {
    blockers.push("PIN_UNREACHABLE");
  } else {
    const probe = await ports.forge.commitExists(reference.repository, reference.commitSha);
    if (!probe.ok) {
      status = "unverified";
      blockers.push(probe.reason === "unauthenticated" ? "PIN_AUTH_MISSING" : "PIN_UNAVAILABLE");
    } else if (probe.value === "missing") {
      blockers.push("PIN_UNREACHABLE");
    } else {
      reachable = true;
      // The lock's tree is only trustworthy when it independently matches the tree
      // the provider reports for the pinned commit. An unverifiable tree is reported
      // as unverified, never as a passing lock.
      const tree = await ports.forge.commitTree(reference.repository, reference.commitSha);
      if (!tree.ok) {
        status = "unverified";
        blockers.push(tree.reason === "unauthenticated" ? "PIN_AUTH_MISSING" : "PIN_UNAVAILABLE");
      } else if (lock.tree !== null && tree.value !== lock.tree) {
        lockConsistent = false;
        if (!blockers.includes("PIN_LOCK_MISMATCH")) blockers.push("PIN_LOCK_MISMATCH");
      }
    }
  }

  return {
    pin: selectedPinReport(reference, lockPresent, lockConsistent, reachable, status),
    blockers,
  };
}
