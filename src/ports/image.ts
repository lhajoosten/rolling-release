import type { ReleaseProposalPorts } from "./proposal.ts";
import type { ReleasePublicationGitPort, ReleasePublicationPort } from "./publication.ts";
import type {
  ImageArchiveRecord,
  ImageBuildInput,
  ImageManifestRecord,
  ImageObservation,
  ImagePublicationCapabilities,
  ImageVerificationRecord,
} from "../domain/image/publication.ts";

export type { ImagePublicationCapabilities } from "../domain/image/publication.ts";

export interface ImageBuildRequest {
  readonly input: ImageBuildInput;
  readonly idempotencyKey: string;
}

export interface ImageManifestRequest {
  readonly repository: string;
  readonly tag: string;
  readonly expectedDigest: string;
  readonly idempotencyKey: string;
}

export interface ImageVerifyRequest {
  readonly repository: string;
  readonly tag: string;
  readonly digest: string;
  readonly expectedRevisionLabel: string;
  readonly expectedRuntimeVersion: string;
  readonly expectedPlatform: ImageBuildInput["platform"];
}

export type ImageWriteResult<T> =
  | { readonly status: "created"; readonly value: T }
  | { readonly status: "existing"; readonly value: T }
  | { readonly status: "lost"; readonly detail?: string }
  | { readonly status: "denied"; readonly detail?: string }
  | { readonly status: "conflict"; readonly value?: T; readonly detail?: string };

export type ImageVerificationResult =
  | { readonly ok: true; readonly value: ImageVerificationRecord }
  | { readonly ok: false; readonly detail?: string };

export interface ImagePublicationPort {
  readonly capabilities: ImagePublicationCapabilities;
  observeArchive(request: {
    readonly repository: string;
    readonly tag: string;
  }): Promise<ImageObservation<ImageArchiveRecord>>;
  build(request: ImageBuildRequest): Promise<ImageWriteResult<ImageArchiveRecord>>;
  observeManifest(request: {
    readonly repository: string;
    readonly tag: string;
  }): Promise<ImageObservation<ImageManifestRecord>>;
  uploadManifest(request: ImageManifestRequest): Promise<ImageWriteResult<ImageManifestRecord>>;
  verify(request: ImageVerifyRequest): Promise<ImageVerificationResult>;
}

export interface ImagePublicationExecution {
  readonly enabled: boolean;
  readonly enableWrites: boolean;
}

export interface ImagePublicationUseCasePorts {
  readonly image: ImagePublicationPort;
  readonly release: ReleasePublicationPort;
  readonly sourceGit: ReleasePublicationGitPort;
}

export type PreparedImagePublicationPorts = ReleaseProposalPorts & ImagePublicationUseCasePorts;
