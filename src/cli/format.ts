import type { DoctorReport } from "../domain/doctor/model.ts";
import type { ImagePublicationResult } from "../domain/image/publication.ts";
import type { ReleasePlanResult } from "../domain/release-plan/model.ts";
import type { ProposalLifecycleResult } from "../domain/proposal/lifecycle.ts";
import type { ReleaseProposalResult } from "../domain/proposal/model.ts";
import type { ReleasePublicationResult } from "../domain/release/publication.ts";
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

function appendPlanBlockers(lines: string[], plan: ReleasePlanResult): void {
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
  appendPlanBlockers(lines, plan);
  return `${lines.join("\n")}\n`;
}

export function renderHumanLifecycleProposal(
  proposal: ReleaseProposalResult | ProposalLifecycleResult,
): string {
  if (proposal.status === "proposed" && "manifest" in proposal)
    return renderHumanProposal(proposal);

  const lines = [
    "Rolling Release proposal (hosted lifecycle)",
    `Status: ${proposal.status.toUpperCase()}`,
  ];
  if (proposal.status === "proposed") {
    lines.push(
      `Repository: ${proposal.proposal.repository}`,
      `Proposal: ${proposal.proposal.id}`,
      `Source: ${proposal.proposal.source}`,
      `Head: ${proposal.proposal.head}`,
      `Tree: ${proposal.proposal.tree}`,
      `Action: ${proposal.action}`,
    );
  }
  if (proposal.status === "blocked") appendProposalBlockers(lines, proposal, "hosted");
  return `${lines.join("\n")}\n`;
}

function appendStageBlocker(
  lines: string[],
  blocker: {
    readonly code: string;
    readonly message: string;
    readonly retryable?: boolean;
    readonly safeAction?: string;
  },
) {
  lines.push(`- ${blocker.code}: ${blocker.message}`);
  if (blocker.retryable !== undefined && blocker.safeAction !== undefined)
    lines.push(`  Retryable: ${yesNo(blocker.retryable)}; ${blocker.safeAction}`);
}

function appendPublicationBlockers(
  lines: string[],
  result: ReleaseProposalResult | ReleasePublicationResult,
): void {
  if (result.status === "blocked" && result.blockers.length > 0) {
    lines.push("", "Blockers:");
    for (const blocker of result.blockers) {
      appendStageBlocker(lines, blocker);
      if (blocker.details?.detail !== undefined)
        lines.push(`  Detail: ${safeCliToken(blocker.details.detail)}`);
    }
  }
}

export function renderHumanPublication(
  result: ReleaseProposalResult | ReleasePublicationResult,
): string {
  if (result.status === "proposed" && "manifest" in result) return renderHumanProposal(result);

  const lines = ["Rolling Release publication", `Status: ${result.status.toUpperCase()}`];
  if (result.status === "published") {
    lines.push(
      `Repository: ${result.release.repository}`,
      `Tag: ${result.tag.tag} (${result.tag.commitSha})`,
      `Release: ${result.release.id}`,
      `Action: ${result.action}`,
    );
  }
  appendPublicationBlockers(lines, result);
  return `${lines.join("\n")}\n`;
}

function appendImageBlockers(
  lines: string[],
  result: Extract<
    ReleaseProposalResult | ImagePublicationResult,
    { readonly blockers: readonly unknown[] }
  >,
): void {
  if (!result.blockers.length) return;
  lines.push("", "Blockers:");
  for (const blocker of result.blockers) appendStageBlocker(lines, blocker);
}

export function renderHumanImage(result: ReleaseProposalResult | ImagePublicationResult): string {
  if (result.status === "proposed" && "manifest" in result) return renderHumanProposal(result);

  const lines = ["Rolling Release image publication", `Status: ${result.status.toUpperCase()}`];
  if (result.status === "image-verified") {
    lines.push(
      `Repository: ${result.archive.repository}`,
      `Tag: ${result.archive.tag}`,
      `Digest: ${result.manifest.digest}`,
      `Action: ${result.action}`,
    );
  }
  if (result.status === "archive-built" || result.status === "image-uploaded") {
    lines.push(`Archive: ${result.archive.archiveSha256}`, `Action: ${result.action}`);
    if (result.status === "image-uploaded") lines.push(`Digest: ${result.manifest.digest}`);
  }
  if (
    result.status === "blocked" ||
    result.status === "archive-built" ||
    result.status === "image-uploaded"
  ) {
    appendImageBlockers(lines, result);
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
  if (proposal.status === "blocked") appendProposalBlockers(lines, proposal, "local");
  return `${lines.join("\n")}\n`;
}

function appendProposalBlockers(
  lines: string[],
  proposal: Extract<ReleaseProposalResult | ProposalLifecycleResult, { status: "blocked" }>,
  mode: "local" | "hosted",
): void {
  if (proposal.blockers.length === 0) return;
  lines.push("", "Blockers:");
  for (const blocker of proposal.blockers) appendProposalBlocker(lines, blocker, mode);
}

function appendProposalBlocker(
  lines: string[],
  blocker: Extract<
    ReleaseProposalResult | ProposalLifecycleResult,
    { status: "blocked" }
  >["blockers"][number],
  mode: "local" | "hosted",
): void {
  lines.push(`- ${blocker.code}: ${blocker.message}`);
  if (mode === "hosted" && "retryable" in blocker)
    lines.push(`  Retryable: ${yesNo(blocker.retryable)}; ${blocker.safeAction}`);
  const details = blocker.details;
  if (
    mode === "local" &&
    details !== undefined &&
    "path" in details &&
    typeof details.path === "string"
  )
    lines.push(`  Path: ${safeCliToken(details.path)}`);
  if (details?.detail !== undefined) lines.push(`  Detail: ${safeCliToken(details.detail)}`);
}
