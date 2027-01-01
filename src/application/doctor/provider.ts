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
  type ReleaseSummary,
  type RepositoryMetadata,
} from "../../domain/doctor/validation.ts";
import type { DoctorPorts, ProbeFailureReason, ProbeResult } from "../../ports/doctor.ts";

export interface ProviderCollection {
  readonly provider: ProviderReport;
  readonly metadata: RepositoryMetadata | null;
  readonly branchRules: readonly BranchRuleReport[] | null;
  readonly tagRules: readonly TagRuleReport[] | null;
  readonly releases: readonly ReleaseSummary[];
  readonly blockers: readonly BlockerCode[];
}

function probeFailure(reason: ProbeFailureReason): BlockerCode {
  if (reason === "unauthenticated") return "PROVIDER_AUTH_MISSING";
  if (reason === "unsupported") return "PROVIDER_UNSUPPORTED";
  return "PROVIDER_UNREACHABLE";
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

function observedCapability(probe: ProbeResult<unknown>, supported: boolean): boolean {
  if (!supported) return false;
  if (probe.ok) return true;
  return probe.reason !== "unsupported";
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

function probeBlockers(probes: readonly ProbeResult<unknown>[]): BlockerCode[] {
  const blockers: BlockerCode[] = [];
  for (const probe of probes) {
    const blocker = failureBlocker(probe);
    if (blocker !== null) blockers.push(blocker);
  }
  return blockers;
}

function decodeMetadata(
  probe: ProbeResult<unknown>,
  repository: string,
): { readonly metadata: RepositoryMetadata | null; readonly blockers: BlockerCode[] } {
  if (!probe.ok) return { metadata: null, blockers: [] };
  const metadata = decodeRepositoryMetadata(probe.value);
  if (metadata === null) return { metadata: null, blockers: ["PROVIDER_READ_FAILED"] };
  return { metadata, blockers: repositoryBlockers(metadata, repository) };
}

function decodeBranchRuleProbe(probe: ProbeResult<unknown>): {
  readonly branchRules: readonly BranchRuleReport[] | null;
  readonly blockers: BlockerCode[];
} {
  if (!probe.ok) return { branchRules: null, blockers: [] };
  const branchRules = decodeBranchRules(probe.value);
  if (branchRules === null) return { branchRules: null, blockers: ["PROVIDER_READ_FAILED"] };
  return { branchRules, blockers: [] };
}

function decodeTagRuleProbe(probe: ProbeResult<unknown>): {
  readonly tagRules: readonly TagRuleReport[] | null;
  readonly blockers: BlockerCode[];
} {
  if (!probe.ok) return { tagRules: null, blockers: [] };
  const tagRules = decodeTagRules(probe.value);
  if (tagRules === null) return { tagRules: null, blockers: ["PROVIDER_READ_FAILED"] };
  return { tagRules, blockers: [] };
}

function releaseCollection(probe: ProbeResult<unknown>): {
  readonly releases: readonly ReleaseSummary[];
  readonly blockers: BlockerCode[];
} {
  if (!probe.ok) return { releases: [], blockers: [] };
  const releases = decodeReleases(probe.value);
  return releases === null
    ? { releases: [], blockers: ["PROVIDER_READ_FAILED"] }
    : { releases, blockers: [] };
}

function unsupportedCollection(forge: DoctorPorts["forge"]): ProviderCollection {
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
    releases: [],
    blockers: ["PROVIDER_UNSUPPORTED"],
  };
}

export async function collectProvider(ports: DoctorPorts): Promise<ProviderCollection> {
  const forge = ports.forge;
  if (!forge.supported) return unsupportedCollection(forge);

  const [repositoryProbe, rulesProbe, tagsProbe, releasesProbe] = await Promise.all([
    forge.readRepository(),
    forge.readBranchRules(),
    forge.readTagRules(),
    forge.readReleases(),
  ]);
  const metadata = decodeMetadata(repositoryProbe, ports.repository);
  const branchRules = decodeBranchRuleProbe(rulesProbe);
  const tagRules = decodeTagRuleProbe(tagsProbe);
  const releases = releaseCollection(releasesProbe);
  const blockers = [
    ...probeBlockers([repositoryProbe, rulesProbe, tagsProbe, releasesProbe]),
    ...metadata.blockers,
    ...branchRules.blockers,
    ...tagRules.blockers,
    ...releases.blockers,
  ];

  return {
    provider: {
      kind: forge.kind,
      status: blockers.length === 0 ? "ok" : "blocked",
      capabilities: {
        repository: observedCapability(repositoryProbe, forge.supported),
        branchRules: observedCapability(rulesProbe, forge.supported),
        tagRules: observedCapability(tagsProbe, forge.supported),
        releases: observedCapability(releasesProbe, forge.supported),
        commitLookup: forge.supported,
      },
      metadata: metadata.metadata === null ? null : metadataReport(metadata.metadata),
    },
    metadata: metadata.metadata,
    branchRules: branchRules.branchRules,
    tagRules: tagRules.tagRules,
    releases: releases.releases,
    blockers,
  };
}
