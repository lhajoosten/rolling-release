import type { DoctorReport } from "../domain/doctor/model.ts";
import type { ReleasePlanResult } from "../domain/release-plan/model.ts";
import type { ReleaseProposalResult } from "../domain/proposal/model.ts";
import { safeCliToken } from "./arguments.ts";

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

export function renderHumanReport(report: DoctorReport): string {
  const status = report.ok ? "OK" : "BLOCKED";
  const lines = [
    "Rolling Release doctor (read-only)",
    `Repository: ${report.repository}`,
    `Status: ${status}`,
    `Observed at: ${report.observedAt}`,
    `Provider: ${report.provider.kind} (${report.provider.status})`,
    `Release branch: ${report.releaseBranch.name} (exists: ${yesNo(report.releaseBranch.exists)}, default: ${yesNo(report.releaseBranch.matchesDefault)})`,
    `Branch protection: ${report.protection.branchRule === null ? "missing" : report.protection.branchRule.pattern}`,
    `Tag protection: ${report.protection.tagRule === null ? "missing" : report.protection.tagRule.pattern}`,
    `Branch write scope: ${yesNo(report.branchWriteScope.allowed)} (${report.branchWriteScope.proposalBranch})`,
    `CI identity: ${report.ciIdentity.kind} (verified: ${yesNo(report.ciIdentity.verified)})`,
    `Pin: ${report.pin.status}${report.pin.commitSha === null ? "" : ` (${report.pin.commitSha})`}`,
    `Baseline: ${report.baseline.status}${report.baseline.reference === null ? "" : ` (${report.baseline.reference})`}`,
    `Manifests: ${report.manifests.status} (${report.manifests.files.length} found)`,
    `Registry: ${report.registry.status}`,
    `Legacy review: ${report.legacyReview.present ? "present (migration required)" : "absent"}`,
  ];
  if (report.blockers.length > 0) {
    lines.push("", "Blockers:");
    for (const blocker of report.blockers)
      lines.push(`- ${blocker.code} [${blocker.area}]: ${blocker.message}`);
  }
  return `${lines.join("\n")}\n`;
}

export function renderHumanPlan(plan: ReleasePlanResult): string {
  const lines = [
    "Rolling Release plan (read-only)",
    `Repository: ${plan.repository}`,
    `Status: ${plan.status.toUpperCase()}`,
    `Source: ${plan.source}`,
    `Digest: ${plan.digest}`,
  ];
  if (plan.version !== null) lines.push(`Version: v${plan.version}`);
  if (plan.blockers.length > 0) {
    lines.push("", "Blockers:");
    for (const blocker of plan.blockers) {
      lines.push(`- ${blocker.code}: ${blocker.message}`);
      if (blocker.details?.commitSha !== undefined)
        lines.push(`  Commit: ${safeCliToken(blocker.details.commitSha)}`);
      if (blocker.details?.subject !== undefined)
        lines.push(`  Subject: ${safeCliToken(blocker.details.subject)}`);
      if (blocker.details?.normalizationRequired === true)
        lines.push("  Normalization required: yes");
    }
  }
  return `${lines.join("\n")}\n`;
}

export function renderHumanProposal(proposal: ReleaseProposalResult): string {
  const lines = [
    "Rolling Release proposal (local generation)",
    `Status: ${proposal.status.toUpperCase()}`,
  ];
  if (proposal.status === "proposed") {
    lines.push(
      `Repository: ${proposal.manifest.repository}`,
      `Source: ${proposal.manifest.source}`,
      `Plan digest: ${proposal.manifest.plan.digest}`,
      `Proposal digest: ${proposal.digest}`,
      `Changed files: ${proposal.manifest.files.length}`,
      `Tree entries: ${proposal.manifest.tree.entries.length}`,
      `Validations: ${proposal.manifest.validation.length}`,
    );
  }
  if (proposal.status === "blocked" && proposal.blockers.length > 0) {
    lines.push("", "Blockers:");
    for (const blocker of proposal.blockers) {
      lines.push(`- ${blocker.code}: ${blocker.message}`);
      if (blocker.details?.path !== undefined)
        lines.push(`  Path: ${safeCliToken(blocker.details.path)}`);
      if (blocker.details?.detail !== undefined)
        lines.push(`  Detail: ${safeCliToken(blocker.details.detail)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
