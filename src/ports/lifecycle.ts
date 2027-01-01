import type {
  ImmutableProposalRecord,
  ProposalLifecycleCapabilities,
  ProposalObservation,
  ProposalStream,
} from "../domain/proposal/lifecycle.ts";
import type { ReleaseProposalPorts } from "./proposal.ts";

export interface ProposalObservationRequest {
  readonly repository: string;
  readonly stream: ProposalStream;
}

export interface ProposalDraft {
  readonly record: ImmutableProposalRecord;
  /** Presentation only. The immutable record retains full release notes. */
  readonly pullRequestBody: string;
}

export interface ProposalCreateRequest extends ProposalDraft {
  readonly idempotencyKey: string;
}

export interface ProposalPublicationObservation {
  readonly pending: boolean;
  readonly detail?: string;
}

export type ProposalCreateResult =
  | { readonly status: "created"; readonly proposal: ImmutableProposalRecord }
  | { readonly status: "existing"; readonly proposal: ImmutableProposalRecord }
  | { readonly status: "lost"; readonly detail?: string }
  | { readonly status: "denied"; readonly detail?: string }
  | { readonly status: "conflict"; readonly proposal?: ImmutableProposalRecord };

/** A qualified lifecycle adapter must implement conditional creation and authoritative read-back. */
export interface ProposalLifecyclePort {
  readonly capabilities: ProposalLifecycleCapabilities;
  /** Fresh native main OID after checking repository, writer and effective protection.
   * Return null when the binding or permission cannot be proven. Never use local HEAD.
   */
  readProtectedHead(repository: string): Promise<string | null>;
  observe(request: ProposalObservationRequest): Promise<ProposalObservation>;
  observePublication?(request: ProposalObservationRequest): Promise<ProposalPublicationObservation>;
  /** Atomically enforce the protected source and exclusive stream claim at mutation time. */
  create(request: ProposalCreateRequest): Promise<ProposalCreateResult>;
}

export interface ReleaseLifecyclePorts extends ReleaseProposalPorts {
  readonly lifecycle: ProposalLifecyclePort;
}
