import type {
  CiIdentityObservation,
  ManifestFile,
  ProviderKind,
  RegistryProbe,
} from "../domain/doctor/model.ts";
import type { ForgeReadFailureReason, ForgeReadResult } from "./forge.ts";

export type { CiIdentityObservation as CiIdentityProbe } from "../domain/doctor/model.ts";
export type { ManifestFile, RegistryProbe } from "../domain/doctor/model.ts";

export type ProbeFailureReason = ForgeReadFailureReason;

export type ProbeResult<T> = ForgeReadResult<T>;

export interface SourceWorkflowEvidence {
  readonly path: string;
  readonly content: string;
}

export interface SourceEvidence {
  readonly workflows: readonly SourceWorkflowEvidence[];
  readonly lock: string | null;
}

export interface WorkspacePort {
  readConfig(): Promise<string | null>;
  readSourceEvidence(): Promise<SourceEvidence>;
  readLegacyReview?(): Promise<string | null>;
  readLegacyInputs?(): Promise<string | null>;
  hasLegacyReview(): Promise<boolean>;
  readManifests(): Promise<readonly ManifestFile[]>;
}

export interface GitTag {
  readonly name: string;
  readonly commitSha: string;
}

export type GitSnapshot =
  | {
      readonly ok: true;
      readonly reason: null;
      readonly currentBranch: string | null;
      readonly headSha: string | null;
      readonly tags: readonly GitTag[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly currentBranch: null;
      readonly headSha: null;
      readonly tags: readonly [];
    };

export interface GitPort {
  readSnapshot(): Promise<GitSnapshot>;
  branchCommit(branch: string): Promise<string | null>;
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  commitExists(sha: string): Promise<boolean>;
}

export interface ForgePort {
  readonly kind: ProviderKind;
  readonly supported: boolean;
  readRepository(): Promise<ProbeResult<unknown>>;
  readBranchRules(): Promise<ProbeResult<unknown>>;
  readTagRules(): Promise<ProbeResult<unknown>>;
  readReleases(): Promise<ProbeResult<unknown>>;
  commitExists(repository: string, sha: string): Promise<ProbeResult<"exists" | "missing">>;
  commitTree(repository: string, sha: string): Promise<ProbeResult<string>>;
}

export interface CiPort {
  readIdentity(): CiIdentityObservation | Promise<CiIdentityObservation>;
}

export interface RegistryPort {
  probe(
    publishImage: boolean,
    options?: { readonly credentialFree?: boolean },
  ): Promise<RegistryProbe>;
}

export interface Clock {
  now(): Date;
}

export interface DoctorPorts {
  readonly repository: string;
  readonly provider: ProviderKind;
  readonly workspace: WorkspacePort;
  readonly git: GitPort;
  readonly forge: ForgePort;
  readonly ci: CiPort;
  readonly registry: RegistryPort;
  readonly clock: Clock;
}
