import { releaseComparison, releaseHeading, repositoryUrl } from "../release-plan/changelog.ts";
import type {
  NativePullRequestEvidence,
  PlannedReleasePlan,
  ReleasePlanChange,
} from "../release-plan/model.ts";
import {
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
      ? "1 PR-merge die wegens truncatie niet kon worden weergegeven"
      : String(count) + " PR-merges die wegens truncatie niet konden worden weergegeven";
  return `... en nog ${omitted}, zie [CHANGELOG.md](${link}).`;
}

// The description is a view of the generated notes, never a publication input.
// Re-render a prefix of complete PRs so headings and required actions agree.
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
  const groups = Map.groupBy(plan.changes, (change) => change.pullRequest);
  let best = withVersion(plan, `# ${releaseHeading(plan)}\n\n` + footer(groups.size, link));
  if (best.length > limit) throw new Error("Cannot represent a bounded changelog description.");
  const included: ReleasePlanChange[] = [];
  let remaining = groups.size;
  for (const group of groups.values()) {
    remaining--;
    if (!remaining) break;
    for (const change of group) included.push(change);
    const notes = render(included);
    const candidate = withVersion(plan, notes + "\n" + footer(remaining, link));
    if (candidate.length > limit) break;
    best = candidate;
  }
  return best;
}
