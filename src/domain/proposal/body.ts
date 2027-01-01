import { releaseComparison, repositoryUrl } from "../release-plan/changelog.ts";
import type {
  NativePullRequestEvidence,
  PlannedReleasePlan,
  ReleasePlanChange,
} from "../release-plan/model.ts";
import {
  changeGroups,
  defaultReleaseSummary,
  renderPullRequestNotes,
  selectRequiredActions,
} from "../release-plan/planner.ts";

const limit = 4000;
type BodyPlan = Pick<
  PlannedReleasePlan,
  "repository" | "provider" | "version" | "baseline" | "notes" | "date" | "changes"
>;

function changelogUrl(plan: BodyPlan, head: string): string {
  const repo = repositoryUrl(plan);
  return plan.provider === "ado"
    ? `${repo}?path=%2FCHANGELOG.md&version=GC${head}`
    : `${repo}/blob/${head}/CHANGELOG.md`;
}

function withVersion(plan: BodyPlan, text: string): string {
  const previous = plan.baseline?.version;
  return previous
    ? text.trimEnd() + "\n\n---\n\n" + releaseComparison(plan, previous)
    : text.trimEnd();
}

function footer(count: number, link: string): string {
  const omitted =
    count === 1
      ? "1 PR-merge die niet volledig wordt getoond"
      : String(count) + " PR-merges die niet volledig worden getoond";
  return `... en nog ${omitted}, zie [CHANGELOG.md](${link}).`;
}

// The description is a view of the generated notes, never a publication input.
// Admit whole bullets in changelog order. Account for actions and both links
// before accepting a row, including when only part of one PR fits.
export function renderProposalBody(
  plan: BodyPlan,
  pulls: readonly Pick<NativePullRequestEvidence, "number" | "requiredAction">[],
  head: string,
  draftSummary = defaultReleaseSummary(plan.changes),
): string {
  if (!plan.changes.length) throw new Error("Cannot represent a bounded changelog description.");
  const render = (changes: readonly ReleasePlanChange[]) =>
    renderPullRequestNotes({
      ...plan,
      changes,
      draftSummary,
      requiredActions: selectRequiredActions(pulls, changes),
    });
  const full = withVersion(plan, render(plan.changes));
  if (full.length <= limit) return full;

  const link = changelogUrl(plan, head);
  const remaining = new Map<number, number>();
  for (const change of plan.changes)
    remaining.set(change.pullRequest, (remaining.get(change.pullRequest) ?? 0) + 1);
  const included: ReleasePlanChange[] = [];
  const bounded = (count: number) =>
    withVersion(plan, render(included) + "\n" + footer(count, link));
  let best = bounded(remaining.size);
  if (best.length > limit) throw new Error("Cannot represent a bounded changelog description.");
  for (const change of changeGroups(plan.changes).flatMap((group) => group.entries)) {
    const number = change.pullRequest;
    const left = remaining.get(number)! - 1;
    included.push(change);
    const candidate = bounded(remaining.size - Number(left === 0));
    if (candidate.length > limit) {
      included.pop();
      continue;
    }
    if (left === 0) remaining.delete(number);
    else remaining.set(number, left);
    best = candidate;
  }
  return best;
}
