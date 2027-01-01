import type { ReleaseConfig } from "../domain/config/release-config.ts";
import type { PlannedReleasePlan, ReleasePlanEvidence } from "../domain/release-plan/model.ts";
import type { ReleaseProposalResult } from "../domain/proposal/model.ts";
import type { ReleasePlanPorts } from "./release-plan.ts";

export interface ProposalGenerationInput {
  readonly plan: PlannedReleasePlan;
  readonly evidence: ReleasePlanEvidence;
  readonly config: ReleaseConfig;
  /** Null generates and verifies the tree without publishing a local directory. */
  readonly output: string | null;
}

export interface ProposalPort {
  generate(input: ProposalGenerationInput): Promise<ReleaseProposalResult>;
}

export interface ReleaseProposalPorts extends ReleasePlanPorts {
  readonly proposal: ProposalPort;
}
