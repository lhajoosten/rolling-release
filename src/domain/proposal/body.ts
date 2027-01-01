import type {
  NativePullRequestEvidence,
  PlannedReleasePlan,
  ReleasePlanChange,
} from "../release-plan/model.ts";
import { renderReleaseNotes, selectRequiredActions } from "../release-plan/planner.ts";

const limit = 4000;
type BodyPlan = Pick<
  PlannedReleasePlan,
  "repository" | "provider" | "version" | "baseline" | "notes" | "date" | "changes"
>;

function changelogUrl(plan: BodyPlan, head: string): string {
  const path = plan.repository.split("/").map(encodeURIComponent);
  if (plan.provider === "ado") {
    const [org, project, repo] = path;
    return `https://dev.azure.com/${org}/${project}/_git/${repo}?path=%2FCHANGELOG.md&version=GC${head}`;
  }
  const origin =
    plan.provider === "github" ? "https://github.com/" : "https://source.tanstack.com/@";
  return `${origin}${path.join("/")}/blob/${head}/CHANGELOG.md`;
}

function footer(count: number, link: string): string {
  const omitted =
    count === 1
      ? "1 PR-merge die wegens truncatie niet kon worden weergegeven"
      : String(count) + " PR-merges die wegens truncatie niet konden worden weergegeven";
  return `... en nog ${omitted}, zie [CHANGELOG.md](${link}).`;
}

// The description is a view of the generated notes, never a publication input.
// Re-render a prefix of complete PRs so headings, summary and required actions agree.
export function renderProposalBody(
  plan: BodyPlan,
  pulls: readonly Pick<NativePullRequestEvidence, "number" | "requiredAction">[],
  head: string,
): string {
  const previous = plan.baseline?.version;
  const prefix = previous
    ? "## v" + previous + "...v" + plan.version + "\n\n"
    : "## v" + plan.version + "\n\n";
  const full = prefix + plan.notes;
  if (full.length <= limit) return full;

  const link = changelogUrl(plan, head);
  const groups = Map.groupBy(plan.changes, (change) => change.pullRequest);
  let best = prefix + footer(groups.size, link);
  if (!groups.size || best.length > limit)
    throw new Error("Cannot represent a bounded changelog description.");
  const included: ReleasePlanChange[] = [];
  let remaining = groups.size;
  for (const group of groups.values()) {
    remaining--;
    if (!remaining) break;
    for (const change of group) included.push(change);
    const notes = renderReleaseNotes({
      ...plan,
      changes: included,
      requiredActions: selectRequiredActions(pulls, included),
    });
    const candidate = prefix + notes + "\n" + footer(remaining, link);
    if (candidate.length > limit) break;
    best = candidate;
  }
  return best;
}
