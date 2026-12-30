import type {
  BlockerCode,
  BranchRuleReport,
  ProviderCapabilities,
  ProviderReport,
  TagRuleReport,
} from "../../domain/doctor/model.ts";
import {
  decodeBranchRules,
  decodeReleases,
  decodeRepositoryMetadata,
  decodeTagRules,
  metadataReport,
  type RepositoryMetadata,
} from "../../domain/doctor/validation.ts";
import type { DoctorPorts, ProbeFailureReason, ProbeResult } from "../../ports/doctor.ts";

export interface ProviderCollection {
  readonly provider: ProviderReport;
  readonly metadata: RepositoryMetadata | null;
  readonly branchRules: readonly BranchRuleReport[] | null;
  readonly tagRules: readonly TagRuleReport[] | null;
  readonly blockers: readonly BlockerCode[];
}

function probeFailure(reason: ProbeFailureReason): BlockerCode {
  return reason === "unauthenticated" ? "PROVIDER_AUTH_MISSING" : "PROVIDER_UNREACHABLE";
}

function failureBlocker(result: ProbeResult<unknown>): BlockerCode | null {
  return result.ok ? null : probeFailure(result.reason);
}

function capabilities(supported: boolean): ProviderCapabilities {
  return {
    repository: supported,
    branchRules: supported,
    tagRules: supported,
    releases: supported,
    commitLookup: supported,
  };
}

function repositoryBlockers(
  metadata: RepositoryMetadata | null,
  repository: string,
): BlockerCode[] {
  if (metadata === null) return [];
  const blockers: BlockerCode[] = [];
  if (`${metadata.owner}/${metadata.name}` !== repository) blockers.push("REPOSITORY_MISMATCH");
  if (metadata.archived) blockers.push("REPOSITORY_ARCHIVED");
  if (metadata.objectFormat !== "sha1") blockers.push("PROVIDER_OBJECT_FORMAT_UNQUALIFIED");
  return blockers;
}

export async function collectProvider(ports: DoctorPorts): Promise<ProviderCollection> {
  const forge = ports.forge;
  if (!forge.supported) {
    return {
      provider: {
        kind: forge.kind,
        status: "blocked",
        capabilities: capabilities(false),
        metadata: null,
      },
      metadata: null,
      branchRules: null,
      tagRules: null,
      blockers: ["PROVIDER_UNSUPPORTED"],
    };
  }

  const [repositoryProbe, rulesProbe, tagsProbe, releasesProbe] = await Promise.all([
    forge.readRepository(),
    forge.readBranchRules(),
    forge.readTagRules(),
    forge.readReleases(),
  ]);
  const blockers: BlockerCode[] = [];
  for (const probe of [repositoryProbe, rulesProbe, tagsProbe, releasesProbe]) {
    const blocker = failureBlocker(probe);
    if (blocker !== null) blockers.push(blocker);
  }

  const metadata = repositoryProbe.ok ? decodeRepositoryMetadata(repositoryProbe.value) : null;
  if (repositoryProbe.ok && metadata === null) blockers.push("PROVIDER_READ_FAILED");
  blockers.push(...repositoryBlockers(metadata, ports.repository));

  const branchRules = rulesProbe.ok ? decodeBranchRules(rulesProbe.value) : null;
  if (rulesProbe.ok && branchRules === null) blockers.push("PROVIDER_READ_FAILED");

  const tagRules = tagsProbe.ok ? decodeTagRules(tagsProbe.value) : null;
  if (tagsProbe.ok && tagRules === null) blockers.push("PROVIDER_READ_FAILED");

  if (releasesProbe.ok && decodeReleases(releasesProbe.value) === null)
    blockers.push("PROVIDER_READ_FAILED");

  return {
    provider: {
      kind: forge.kind,
      status: blockers.length === 0 ? "ok" : "blocked",
      capabilities: capabilities(true),
      metadata: metadata === null ? null : metadataReport(metadata),
    },
    metadata,
    branchRules,
    tagRules,
    blockers,
  };
}
