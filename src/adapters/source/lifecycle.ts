import type { ProposalLifecyclePort } from "../../ports/lifecycle.ts";
import {
  createSourceAppProposalLifecyclePort,
  type SourceAppProposalOptions,
} from "./app-proposal.ts";

/**
 * The hosted Source writer is deliberately fail-closed until atomic ownership, immutable refs and
 * consistent read-back are qualified. No token or network request is needed for this blocker.
 */
export function createSourceProposalLifecyclePort(
  options?: SourceAppProposalOptions,
): ProposalLifecyclePort {
  if (options !== undefined) return createSourceAppProposalLifecyclePort(options);
  return {
    capabilities: {
      createDraft: false,
      atomicCreate: false,
      immutableRefs: false,
      consistentReads: false,
      closePullRequest: false,
    },
    readProtectedHead: async () => null,
    observe: async () => ({
      state: "unknown",
      detail: "Hosted proposal writes are not qualified.",
    }),
    create: async () => ({
      status: "denied",
      detail: "Hosted proposal writes are not qualified.",
    }),
  };
}
