import { sourceObject } from "../../src/source/remote.ts";

export const stableDraft = "stable-source-draft-v1";
export const stableTitle = "chore(release): review next release";
export const stableBody =
  "Review CHANGELOG.md and .rolling-release/review.json at the current head. " +
  "The branch records the release version, reviewed commits and generated files. " +
  "Approve the exact head before merging to publish.";

export function requireReviewState(value, head) {
  const { base, headSha, rules, reviews } = sourceObject(value);
  const policy = sourceObject(rules);
  const state = sourceObject(reviews);
  if (
    base !== "main" ||
    headSha !== head ||
    policy.requirePull !== true ||
    policy.requireUpToDate !== true ||
    policy.requireLinearHistory !== true ||
    policy.dismissStaleApprovals !== true ||
    !Number.isSafeInteger(policy.requiredApprovals) ||
    policy.requiredApprovals < 1 ||
    !Number.isSafeInteger(state.approvals) ||
    state.approvals < 0 ||
    !Number.isSafeInteger(state.stale) ||
    state.stale < 0 ||
    !Array.isArray(state.changesRequestedBy) ||
    !Array.isArray(state.ownersMissing) ||
    !Number.isSafeInteger(state.openThreads) ||
    state.openThreads < 0
  )
    throw Error("Expected Source review policy and evidence for the exact proposal head");
  return { ...state, required: policy.requiredApprovals };
}

export function requireUnreviewedDraft(pr, checks, activity) {
  const reviews = requireReviewState(checks, pr.headSha);
  const { number, kind, state, timeline, next } = sourceObject(activity);
  if (
    number !== pr.number ||
    kind !== "pull" ||
    state !== "open" ||
    !Array.isArray(timeline) ||
    next !== null
  )
    throw Error("Expected complete Source review activity for the open draft");
  if (
    pr.draft !== true ||
    pr.autoMerge ||
    pr.mergeQueue ||
    !Array.isArray(pr.reviewRequests) ||
    pr.reviewRequests.length ||
    reviews.approvals ||
    reviews.stale ||
    reviews.changesRequestedBy.length ||
    reviews.openThreads ||
    timeline
      .map(sourceObject)
      .some(
        (item) =>
          typeof item.event !== "string" ||
          [
            "ready_for_review",
            "converted_to_draft",
            "review_requested",
            "review_request_removed",
          ].includes(item.event),
      )
  )
    throw Error("Release draft is ready or has review activity. A maintainer must refresh it.");
}
