import { isFullGitObjectId } from "../git/object-id.ts";
import type {
  NativePullRequestEvidence,
  OriginalCommitEvidence,
  ReleaseLandingKind,
  ReleasePlanBlockerCode,
} from "../release-plan/model.ts";
import type { ForgeCommit, ForgePullRequest } from "./model.ts";

export class ForgeAssociationError extends Error {
  readonly code: ReleasePlanBlockerCode;

  constructor(code: ReleasePlanBlockerCode, message: string) {
    super(message);
    this.name = "ForgeAssociationError";
    this.code = code;
  }
}

function fail(code: ReleasePlanBlockerCode, message: string): never {
  throw new ForgeAssociationError(code, message);
}

function validCommit(commit: ForgeCommit, repository: string): boolean {
  return (
    commit.repository === repository &&
    isFullGitObjectId(commit.sha) &&
    isFullGitObjectId(commit.tree) &&
    commit.parents.every((parent) => isFullGitObjectId(parent)) &&
    new Set(commit.parents).size === commit.parents.length &&
    commit.subject.length > 0 &&
    commit.authorName.length > 0 &&
    commit.authorEmail.length > 0
  );
}

function reachesBase(commits: readonly ForgeCommit[], head: string, base: string): boolean {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  if (bySha.size !== commits.length) return false;
  const pending = [head];
  const visited = new Set<string>();
  let reachedBase = false;
  while (pending.length > 0) {
    const sha = pending.pop();
    if (sha === undefined) continue;
    if (sha === base) {
      reachedBase = true;
      continue;
    }
    const commit = bySha.get(sha);
    if (commit === undefined || visited.has(sha)) {
      if (commit === undefined) return false;
      continue;
    }
    visited.add(sha);
    pending.push(...commit.parents);
  }
  return reachedBase && visited.size === commits.length;
}

function requiredAction(body: string, number: number): string | null {
  const matches = [...body.matchAll(/^Required action:[ \t]*(.*)$/gimu)];
  if (matches.length > 1)
    fail("ASSOCIATION_CONFLICT", `PR #${number} has multiple Required action lines`);
  const value = matches[0]?.[1]?.trim();
  if (matches.length === 1 && (value === undefined || value.length === 0))
    fail("ASSOCIATION_CONFLICT", `PR #${number} has an empty Required action line`);
  return value ?? null;
}

/** Convert native forge evidence without using PR titles, bodies, or timestamps as change content. */
export function associateForgePullRequest(
  pull: ForgePullRequest,
  repository: string,
): NativePullRequestEvidence {
  if (pull.base.repository !== repository)
    fail("REPOSITORY_MISMATCH", "pull request base belongs to another repository");
  if (pull.base.name !== "main") fail("ASSOCIATION_CONFLICT", "pull request does not target main");
  if (pull.state !== "merged" || pull.landing === null)
    fail("ASSOCIATION_CONFLICT", "merged pull request has no native landing");
  const author = pull.author;
  if (author === null) fail("ATTRIBUTION_INVALID", "pull request author is unavailable");
  if (pull.originalCommits.length === 0)
    fail("MISSING_ORIGINAL_EVIDENCE", "merged pull request has no original commits");
  if (pull.mergeBase === null)
    fail("ASSOCIATION_CONFLICT", "merged pull request has no merge base");
  if (!pull.originalCommits.every((commit) => validCommit(commit, pull.head.repository)))
    fail("ASSOCIATION_CONFLICT", "original commit evidence is malformed");

  const head = pull.originalCommits.find((commit) => commit.sha === pull.head.sha);
  if (head === undefined || head.tree !== pull.head.tree)
    fail("ASSOCIATION_CONFLICT", "pull request head is absent or has a different tree");
  const landing = pull.landing;
  if (
    !isFullGitObjectId(landing.sha) ||
    !isFullGitObjectId(landing.tree) ||
    landing.parents.some((parent) => !isFullGitObjectId(parent)) ||
    landing.tree !== head.tree
  )
    fail("ASSOCIATION_CONFLICT", "landing tree or identity does not match the head");
  if (!isFullGitObjectId(pull.mergeBase.sha))
    fail("ASSOCIATION_CONFLICT", "merge base is malformed");
  if (
    landing.sha === pull.head.sha ||
    pull.originalCommits.some((commit) => commit.sha === landing.sha)
  )
    fail("ASSOCIATION_CONFLICT", "landing is not an independent native merge identity");

  let landingKind: ReleaseLandingKind;
  if (landing.parents.length === 2 && landing.parents[1] === pull.head.sha) {
    landingKind = "merge";
  } else if (landing.parents.length === 1) {
    landingKind =
      pull.base.sha === pull.mergeBase.sha && pull.originalCommits.length > 1
        ? "stacked-squash"
        : "squash";
  } else {
    fail("ASSOCIATION_CONFLICT", "unsupported native landing shape");
  }

  const recordedBase = pull.base.sha;
  const provenBase = pull.mergeBase.sha;
  let baseSha = recordedBase;
  if (recordedBase !== provenBase) {
    if (!reachesBase(pull.originalCommits, pull.head.sha, provenBase))
      fail("ASSOCIATION_CONFLICT", "stale comparison base has no complete native proof");
    if (landingKind !== "merge" && landing.parents[0] !== provenBase)
      fail("ASSOCIATION_CONFLICT", "stale comparison base does not match the landing parent");
    baseSha = provenBase;
  }
  if (!reachesBase(pull.originalCommits, pull.head.sha, baseSha))
    fail("ASSOCIATION_CONFLICT", "original commit graph is incomplete");
  if (landingKind === "squash" && landing.parents[0] !== baseSha)
    fail("ASSOCIATION_CONFLICT", "squash landing has the wrong parent");
  if (landingKind === "merge" && landing.parents[0] !== baseSha)
    fail("ASSOCIATION_CONFLICT", "merge landing has the wrong first parent");

  const originalCommits: OriginalCommitEvidence[] = pull.originalCommits.map((commit) => ({
    sha: commit.sha,
    subject: commit.subject,
    author,
    gitAuthor: { name: commit.authorName, email: commit.authorEmail },
    parents: commit.parents,
    tree: commit.tree,
    corroboration: { kind: "local-git" },
  }));

  return {
    number: pull.number,
    state: "merged",
    commitCount: originalCommits.length,
    base: { repository, ref: pull.base.name, sha: baseSha },
    head: {
      repository: pull.head.repository,
      ref: pull.head.name,
      sha: pull.head.sha,
      tree: pull.head.tree,
    },
    landingKind,
    landings: [landing.sha],
    originalCommits,
    requiredAction: requiredAction(pull.body, pull.number),
  };
}
