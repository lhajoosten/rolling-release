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
import type { ReleasePlanEvidence } from "../domain/release-plan/model.ts";
import { ReleaseGitReadError } from "../ports/release-plan.ts";
import type { ReleaseProposalPorts } from "../ports/proposal.ts";
import { planRelease } from "./plan-release.ts";

function blocked(
  code: Parameters<typeof makeProposalBlocker>[0],
  details?: ProposalBlockerDetails,
): ReleaseProposalResult {
  return { status: "blocked", blockers: [makeProposalBlocker(code, details)] };
}

export async function proposeRelease(
  ports: ReleaseProposalPorts,
  output: string,
): Promise<ReleaseProposalResult> {
  const evidenceRead = Promise.resolve().then(() => ports.readEvidence());
  const plan = await planRelease({ ...ports, readEvidence: () => evidenceRead });

  if (plan.status === "blocked") {
    return blocked("PLAN_BLOCKED", {
      planBlockers: plan.blockers.map((blocker) => ({ code: blocker.code })),
    });
  }
  if (plan.status !== "planned") return blocked("PLAN_NOT_PLANNED");
  if (plan.objectFormat === null) return blocked("GIT_UNAVAILABLE");

  let evidence: ReleasePlanEvidence;
  try {
    evidence = parseReleasePlanEvidence(await evidenceRead);
  } catch {
    return blocked("PLAN_BLOCKED", { detail: "The captured evidence could not be reused." });
  }
  if (
    evidence.source !== plan.source ||
    evidence.repository !== plan.repository ||
    evidence.provider !== plan.provider
  )
    return blocked("PLAN_BLOCKED", { detail: "The captured evidence changed during planning." });

  let rawConfig: string | null;
  try {
    rawConfig = await ports.git.readTrackedFile(plan.source, releaseConfigPath);
  } catch (error) {
    if (error instanceof ReleaseGitReadError) return blocked("GIT_UNAVAILABLE");
    return blocked("CONFIG_INVALID");
  }

  let config: ReleaseConfig;
  try {
    config = parseReleaseConfig(rawConfig);
  } catch {
    return blocked("CONFIG_INVALID");
  }

  return ports.proposal.generate({ plan, evidence, config, output });
}
