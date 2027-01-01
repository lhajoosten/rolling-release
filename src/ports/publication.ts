import type { ForgeCommit } from "../domain/forge/model.ts";
import type { ReleaseProposalPorts } from "./proposal.ts";
import type {
  PublicationObservation,
  ReleasePublicationCapabilities,
  ReleasePublicationInput,
  ReleaseTagRecord,
  VendorReleaseRecord,
} from "../domain/release/publication.ts";

export type { ReleasePublicationCapabilities } from "../domain/release/publication.ts";

export interface ReleaseTagRequest {
  readonly repository: string;
  readonly tag: string;
  readonly targetOid: string;
  readonly idempotencyKey: string;
}

export interface ReleaseReleaseRequest {
  readonly repository: string;
  readonly tag: string;
  readonly name: string;
  readonly body: string;
  readonly targetOid: string;
  readonly expectedReleaseId: string | null;
  readonly idempotencyKey: string;
}

export type PublicationWriteResult<T> =
  | { readonly status: "created"; readonly value: T }
  | { readonly status: "existing"; readonly value: T }
  | { readonly status: "lost"; readonly detail?: string }
  | { readonly status: "denied"; readonly detail?: string }
  | { readonly status: "conflict"; readonly value?: T; readonly detail?: string };

export interface ReleasePublicationGitPort {
  readCommit(
    sha: string,
    landing?: ReleasePublicationInput["landing"],
  ): Promise<ForgeCommit | null>;
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
}

export interface ReleasePublicationPort {
  readonly capabilities: ReleasePublicationCapabilities;
  observeTag(request: {
    readonly repository: string;
    readonly tag: string;
  }): Promise<PublicationObservation<ReleaseTagRecord>>;
  observeRelease(request: {
    readonly repository: string;
    readonly tag: string;
  }): Promise<PublicationObservation<VendorReleaseRecord>>;
  createTag(request: ReleaseTagRequest): Promise<PublicationWriteResult<ReleaseTagRecord>>;
  publishRelease(
    request: ReleaseReleaseRequest,
  ): Promise<PublicationWriteResult<VendorReleaseRecord>>;
}

export interface ReleasePublicationPorts {
  readonly git: ReleasePublicationGitPort;
  readonly publication: ReleasePublicationPort;
}

export interface ReleasePublicationAuthorityRequest {
  readonly repository: string;
  readonly landingSha: string;
  readonly previousMain: string;
  readonly protectedHead: string;
  readonly evidence: ReleasePublicationInput;
}

export interface ReleasePublicationAuthorityPort {
  /** Observe the current protected branch separately from the checkout of the frozen source. */
  readProtectedHead(repository: string): Promise<string | null>;
  /** Verify native authorization and the full review evidence against this exact protected head. */
  check(request: ReleasePublicationAuthorityRequest): Promise<boolean>;
}

/** Provider-native publication ports supplied only after that vendor's authority is qualified. */
export interface ReleasePublicationProviderPorts {
  readonly publication: ReleasePublicationPort;
  readonly publicationGit: ReleasePublicationGitPort;
  readonly authority: ReleasePublicationAuthorityPort;
}

export interface ReleasePublicationUseCasePorts
  extends ReleaseProposalPorts, ReleasePublicationProviderPorts {
  readonly publication: ReleasePublicationPort;
  readonly publicationGit: ReleasePublicationGitPort;
  readonly authority: ReleasePublicationAuthorityPort;
}
