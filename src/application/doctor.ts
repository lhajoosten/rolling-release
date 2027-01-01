import type { BlockerCode, DoctorBlocker, DoctorReport } from "../domain/doctor/model.ts";

import {
  evaluateCiIdentity,
  evaluateManifests,
  evaluateProtection,
  evaluateReleaseBranch,
  evaluateWriteScope,
  blockersFor,
} from "../domain/doctor/policy.ts";
import type { DoctorPorts } from "../ports/doctor.ts";
import { collectConfig } from "./doctor/config.ts";
import { collectGitBaseline } from "./doctor/git.ts";
import { collectPin } from "./doctor/pin.ts";
import { collectProvider } from "./doctor/provider.ts";
import { evaluateRegistry } from "./doctor/registry.ts";

async function registryObservation(ports: DoctorPorts, publish: boolean) {
  return evaluateRegistry(await ports.registry.probe(publish, { credentialFree: true }), publish);
}

async function collectDoctorObservations(ports: DoctorPorts) {
  const observedAt = ports.clock.now().toISOString();
  const config = await collectConfig(ports.workspace);
  const provider = await collectProvider(ports);
  const releaseBranch = evaluateReleaseBranch(provider.metadata);
  const protection = evaluateProtection(
    provider.metadata?.defaultBranch ?? null,
    provider.branchRules,
    provider.tagRules,
  );

  const snapshot = await ports.git.readSnapshot();
  const git = await collectGitBaseline(
    ports,
    snapshot,
    config.config.startSha,
    {
      providerSupported: ports.forge.supported,
      providerObjectFormat: provider.metadata?.objectFormat ?? null,
    },
    provider.releases,
  );
  const headSha = snapshot.ok ? snapshot.headSha : null;

  const ciObservation = await ports.ci.readIdentity();
  const writeScope = evaluateWriteScope(provider.metadata, ciObservation, {
    repository: ports.repository,
    headSha,
    branches: provider.metadata?.branches ?? [],
  });

  const evidence = await ports.workspace.readSourceEvidence();
  const pin = await collectPin(ports, evidence, ports.forge.supported);

  const ci = evaluateCiIdentity(ciObservation, ports.repository, headSha);
  const manifests = evaluateManifests(
    await ports.workspace.readManifests(),
    config.config.versionDirectories ?? {},
  );

  const legacyPresent = await ports.workspace.hasLegacyReview();
  const registry = await registryObservation(ports, config.config.publishImage === true);
  return {
    observedAt,
    config,
    provider,
    releaseBranch,
    protection,
    writeScope,
    pin,
    git,
    ci,
    manifests,
    legacyPresent,
    registry,
  };
}

function doctorBlockers(
  observations: Awaited<ReturnType<typeof collectDoctorObservations>>,
): readonly (BlockerCode | null)[] {
  const {
    config,
    provider,
    releaseBranch,
    protection,
    writeScope,
    pin,
    git,
    ci,
    manifests,
    legacyPresent,
    registry,
  } = observations;

  return [
    ...config.blockers,
    ...provider.blockers,
    ...releaseBranch.blockers,
    ...protection.blockers,
    writeScope.blocker,
    ...pin.blockers,
    ...git.blockers,
    ci.blocker,
    manifests.blocker,
    legacyPresent ? "LEGACY_REVIEW_PRESENT" : null,
    registry.blocker,
  ];
}

export async function runDoctor(ports: DoctorPorts): Promise<DoctorReport> {
  const observations = await collectDoctorObservations(ports);
  const blockers: DoctorBlocker[] = blockersFor(doctorBlockers(observations));
  const {
    observedAt,
    provider,
    releaseBranch,
    protection,
    writeScope,
    pin,
    git,
    ci,
    manifests,
    legacyPresent,
    registry,
  } = observations;

  return {
    schemaVersion: 1,
    command: "doctor",
    mode: "read-only",
    observedAt,
    ok: blockers.length === 0,
    repository: ports.repository,
    provider: provider.provider,
    releaseBranch: releaseBranch.releaseBranch,
    protection: protection.protection,
    branchWriteScope: writeScope.branchWriteScope,
    ciIdentity: ci.ciIdentity,
    pin: pin.pin,
    baseline: git.baseline,
    manifests: manifests.manifests,
    registry: registry.registry,
    legacyReview: { present: legacyPresent, migrationRequired: legacyPresent },
    blockers,
  };
}
