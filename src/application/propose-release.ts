import {
  parseReleaseConfig,
  releaseConfigPath,
  type ReleaseConfig,
} from "../domain/config/release-config.ts";
import {
  makeProposalBlocker,
  type ProposalBlockerDetails,
  type ReleaseProposalResult,
} from "../domain/proposal/model.ts";
import { parseReleasePlanEvidence } from "../domain/release-plan/evidence.ts";
import type { PlannedReleasePlan, ReleasePlanEvidence } from "../domain/release-plan/model.ts";
import { ReleaseGitReadError } from "../ports/release-plan.ts";
import type { ReleaseProposalPorts } from "../ports/proposal.ts";
import { planRelease } from "./plan-release.ts";

function blocked(
  code: Parameters<typeof makeProposalBlocker>[0],
  details?: ProposalBlockerDetails,
): ReleaseProposalResult {
  return { status: "blocked", blockers: [makeProposalBlocker(code, details)] };
}

export interface PreparedProposal {
  readonly ok: true;
  readonly plan: PlannedReleasePlan;
  readonly evidence: ReleasePlanEvidence;
  readonly config: ReleaseConfig;
}

export type ProposalPreparation =
  | PreparedProposal
  | { readonly ok: false; readonly result: ReleaseProposalResult };

/** Shared plan/config preparation keeps local generation and hosted reconciliation identical. */
export async function prepareProposal(ports: ReleaseProposalPorts): Promise<ProposalPreparation> {
  const evidenceRead = Promise.resolve().then(() => ports.readEvidence());
  const plan = await planRelease({ ...ports, readEvidence: () => evidenceRead });

  if (plan.status === "blocked") {
    return {
      ok: false,
      result: blocked("PLAN_BLOCKED", {
        planBlockers: plan.blockers.map((blocker) => ({ code: blocker.code })),
      }),
    };
  }
  if (plan.status !== "planned") return { ok: false, result: blocked("PLAN_NOT_PLANNED") };
  if (plan.objectFormat === null) return { ok: false, result: blocked("GIT_UNAVAILABLE") };

  let evidence: ReleasePlanEvidence;
  try {
    evidence = parseReleasePlanEvidence(await evidenceRead);
  } catch {
    return {
      ok: false,
      result: blocked("PLAN_BLOCKED", {
        detail: "The captured evidence could not be reused.",
      }),
    };
  }
  if (
    evidence.source !== plan.source ||
    evidence.repository !== plan.repository ||
    evidence.provider !== plan.provider
  )
    return {
      ok: false,
      result: blocked("PLAN_BLOCKED", {
        detail: "The captured evidence changed during planning.",
      }),
    };

  return prepareConfiguration(ports, plan, evidence);
}

async function prepareConfiguration(
  ports: ReleaseProposalPorts,
  plan: PlannedReleasePlan,
  evidence: ReleasePlanEvidence,
): Promise<ProposalPreparation> {
  let rawConfig: string | null;
  try {
    rawConfig = await ports.git.readTrackedFile(plan.source, releaseConfigPath);
  } catch (error) {
    if (error instanceof ReleaseGitReadError)
      return { ok: false, result: blocked("GIT_UNAVAILABLE") };
    return { ok: false, result: blocked("CONFIG_INVALID") };
  }

  let config: ReleaseConfig;
  try {
    config = parseReleaseConfig(rawConfig);
  } catch {
    return { ok: false, result: blocked("CONFIG_INVALID") };
  }

  return { ok: true, plan, evidence, config };
}

export async function proposeRelease(
  ports: ReleaseProposalPorts,
  output: string,
): Promise<ReleaseProposalResult> {
  const prepared = await prepareProposal(ports);
  if (!prepared.ok) return prepared.result;
  return generatePrepared(ports, prepared, output);
}

/** Pin the provider even when offline planning would infer it from a capture. */
export async function generateHostedProposal(ports: ReleaseProposalPorts) {
  const prepared = await prepareProposal({ ...ports, providerSelected: true });
  if (!prepared.ok) return prepared;
  const generated = await generatePrepared(ports, prepared, null);
  if (generated.status === "blocked") return { ok: false as const, result: generated };
  return {
    ok: true as const,
    prepared,
    manifest: generated.manifest,
    pullRequestBody: generated.pullRequestBody,
  };
}

export function generatePrepared(
  ports: ReleaseProposalPorts,
  prepared: PreparedProposal,
  output: string | null,
) {
  return ports.proposal.generate({
    plan: prepared.plan,
    evidence: prepared.evidence,
    config: prepared.config,
    output,
  });
}
