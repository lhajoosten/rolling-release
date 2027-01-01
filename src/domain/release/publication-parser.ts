import { gitObjectFormat, isFullGitObjectId } from "../git/object-id.ts";
import type { GitObjectFormat } from "../git/object-id.ts";
import { parseImmutableProposal } from "../proposal/lifecycle-parser.ts";
import { isValidAuthor } from "../release-plan/planner.ts";
import {
  isVerifiedGitHubAppIdentity,
  isVerifiedGitHubSquashMessage,
  validApprovalActor,
} from "./publication.ts";
import type {
  GitHubSquashEvidence,
  GitHubUserIdentity,
  ReleaseLandingEvidence,
  ReleaseMergeMethod,
  ReleasePublicationInput,
} from "./publication.ts";

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" &&
    value.length <= 1_048_576 &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
    ? value
    : null;
}

function isMergeMethod(value: unknown): value is ReleaseMergeMethod {
  return value === "merge" || value === "squash";
}

function stringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const item of value) {
    const parsed = text(item);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return items;
}

type Fields = Record<string, unknown>;

function oid(value: unknown, format: GitObjectFormat): value is string {
  return isFullGitObjectId(value) && gitObjectFormat(value) === format;
}

function landingIdentity(value: Fields, format: GitObjectFormat) {
  const repository = text(value.repository);
  const { head, sha, tree, previousMain, mergeMethod } = value;
  if (
    repository === null ||
    !repositoryPattern.test(repository) ||
    value.base !== "main" ||
    !isMergeMethod(mergeMethod)
  )
    return null;
  if (!oid(head, format) || !oid(sha, format) || !oid(tree, format) || !oid(previousMain, format))
    return null;
  return { repository, base: "main", head, sha, tree, previousMain, mergeMethod } as const;
}

function landingPolicy(value: Fields) {
  const { humanMerge, dismissedApprovals, requiredApprovals } = value;
  if (
    typeof humanMerge !== "boolean" ||
    typeof dismissedApprovals !== "boolean" ||
    typeof requiredApprovals !== "number" ||
    !Number.isSafeInteger(requiredApprovals) ||
    requiredApprovals < 0
  )
    return null;
  const requiredChecks = stringArray(value.requiredChecks);
  const checks = stringArray(value.checks);
  if (!requiredChecks || !checks) return null;
  return { humanMerge, dismissedApprovals, requiredApprovals, requiredChecks, checks };
}

function landingAttribution(value: Fields) {
  const merger = text(value.merger);
  const author = text(value.author);
  if (
    !merger ||
    merger.trim() !== merger ||
    !author ||
    !isValidAuthor(author) ||
    !isRecord(value.gitAuthor)
  )
    return null;
  const name = text(value.gitAuthor.name);
  const email = text(value.gitAuthor.email);
  if (!name || !email) return null;
  return { merger, author, gitAuthor: { name, email } };
}

function parseGitHubIdentity(value: unknown): GitHubUserIdentity | null {
  if (!isRecord(value)) return null;
  const { id, type } = value;
  const login = text(value.login);
  if (typeof id !== "number" || !Number.isSafeInteger(id) || type !== "Bot" || login === null)
    return null;
  return { id, login, type };
}

function gitHubAuthor(value: unknown) {
  const commitIdentity = parseGitHubIdentity(value);
  if (!commitIdentity || !isRecord(value)) return null;
  const name = text(value.name),
    email = text(value.email);
  if (name === null || email === null) return null;
  return { ...commitIdentity, name, email };
}
function isPullNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0;
}
function parseGitHubSquash(value: unknown, subject: string): GitHubSquashEvidence | null {
  if (!isRecord(value)) return null;
  const pullRequestNumber = value.pullRequestNumber;
  const pullRequestAuthor = parseGitHubIdentity(value.pullRequestAuthor);
  const commitAuthor = gitHubAuthor(value.commitAuthor);
  const squashMessage = value.squashMessage;
  const hasCurrentHeadChangesRequested = value.hasCurrentHeadChangesRequested;
  if (
    !isPullNumber(pullRequestNumber) ||
    pullRequestAuthor === null ||
    commitAuthor === null ||
    typeof hasCurrentHeadChangesRequested !== "boolean" ||
    typeof squashMessage !== "string" ||
    !isVerifiedGitHubAppIdentity(pullRequestAuthor, commitAuthor) ||
    !isVerifiedGitHubSquashMessage(squashMessage, subject, pullRequestNumber)
  )
    return null;
  return {
    pullRequestNumber,
    squashMessage,
    pullRequestAuthor,
    commitAuthor,
    hasCurrentHeadChangesRequested,
  };
}

function landingHistory(value: Fields, format: GitObjectFormat) {
  if (!Array.isArray(value.parents) || !Array.isArray(value.approvals)) return null;
  const parents: string[] = [];
  for (const parent of value.parents) {
    if (!oid(parent, format)) return null;
    parents.push(parent);
  }
  const approvals: { sha: string; actor: string }[] = [];
  for (const item of value.approvals) {
    if (!isRecord(item) || !oid(item.sha, format)) return null;
    const actor = text(item.actor);
    if (actor === null || !validApprovalActor(actor)) return null;
    approvals.push({ sha: item.sha, actor });
  }
  return { parents, approvals };
}

function parseBase(value: Record<string, unknown>, format: GitObjectFormat) {
  const identity = landingIdentity(value, format);
  const policy = landingPolicy(value);
  const attribution = landingAttribution(value);
  const history = landingHistory(value, format);
  const subject = text(value.subject);
  const body = value.body === null ? null : text(value.body);
  if (
    !identity ||
    !policy ||
    !attribution ||
    !history ||
    subject === null ||
    (value.body !== null && body === null)
  )
    return null;
  return {
    repository: identity.repository,
    base: "main" as const,
    head: identity.head,
    sha: identity.sha,
    tree: identity.tree,
    parents: history.parents,
    subject,
    body,
    mergeMethod: identity.mergeMethod,
    previousMain: identity.previousMain,
    ...attribution,
    humanMerge: policy.humanMerge,
    requiredChecks: policy.requiredChecks,
    checks: policy.checks,
    requiredApprovals: policy.requiredApprovals,
    approvals: history.approvals,
    dismissedApprovals: policy.dismissedApprovals,
  };
}
function parseLanding(value: unknown, format: GitObjectFormat): ReleaseLandingEvidence | null {
  if (!isRecord(value)) return null;
  const base = parseBase(value, format);
  if (!base) return null;
  if (value.provider === "github") {
    return githubLanding(value, base);
  }
  if (
    (value.provider !== "azure-devops" && value.provider !== "source") ||
    value.github !== undefined
  )
    return null;
  return { ...base, provider: value.provider };
}

function matchesProposal(
  landing: ReleaseLandingEvidence,
  proposal: ReleasePublicationInput["proposal"],
) {
  return (
    landing.repository === proposal.repository &&
    landing.head === proposal.head &&
    landing.tree === proposal.tree &&
    landing.subject === proposal.title &&
    landing.body === null
  );
}

export function parseReleasePublicationInput(value: unknown): ReleasePublicationInput | null {
  if (!isRecord(value)) return null;
  const proposal = parseImmutableProposal(value.proposal);
  if (proposal === null) return null;
  const landing = parseLanding(value.landing, proposal.objectFormat);
  if (landing === null) return null;
  if (!matchesProposal(landing, proposal)) return null;
  let expectedReleaseId: string | undefined;
  if (value.expectedReleaseId !== undefined) {
    const parsed = text(value.expectedReleaseId);
    if (parsed === null || parsed.length === 0 || parsed.trim() !== parsed) return null;
    expectedReleaseId = parsed;
  }

  return {
    proposal,
    landing,
    ...(expectedReleaseId === undefined ? {} : { expectedReleaseId }),
  };
}

function githubLanding(
  value: Record<string, unknown>,
  base: NonNullable<ReturnType<typeof parseBase>>,
): ReleaseLandingEvidence | null {
  const github = parseGitHubSquash(value.github, base.subject);
  if (
    github === null ||
    base.mergeMethod !== "squash" ||
    base.author !== github.commitAuthor.login ||
    base.gitAuthor.name !== github.commitAuthor.name ||
    base.gitAuthor.email !== github.commitAuthor.email
  )
    return null;
  return { ...base, provider: "github", github };
}
