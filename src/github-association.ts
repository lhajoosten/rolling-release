import { isDeepStrictEqual } from "node:util";

import { inspectCommit, inspectCommitTreeSha, inspectPendingRelease } from "./git.ts";
import type { GitCommitEvidence, PendingReleaseInspection } from "./git.ts";
import { GitHubReadError, readGitHubJson } from "./github.ts";
import type { GitHubRead } from "./github.ts";
import type {
  AssociatedPullRequest,
  CapturedPullRequest,
  PullRequestAssociation,
  PullRequestCommitEvidence,
} from "./snapshot/association.ts";

export type {
  AssociatedPullRequest,
  PullRequestAssociation,
  PullRequestCommitEvidence,
} from "./snapshot/association.ts";

import type { StackBase } from "./snapshot/association.ts";
import {
  ancestors,
  stackedLandingOwners,
  validateSquashStackMember,
} from "./snapshot/stacked-landing.ts";

function isReserved(branch: string) {
  return (
    branch === "release/next" ||
    branch === "release/changelog-backfill" ||
    branch.startsWith("release-log/") ||
    branch.startsWith("release-log-series/")
  );
}

export type AssociationErrorCode =
  | "invalid-input"
  | "invalid-response"
  | "collection-limit"
  | "github-read-failed"
  | "unassociated-commit"
  | "ambiguous-association"
  | "partial-membership"
  | "incomplete-evidence"
  | "metadata-changed"
  | "automation-unverified";

export class PullRequestAssociationError extends Error {
  readonly code: AssociationErrorCode;
  constructor(code: AssociationErrorCode, message: string) {
    super(message);
    this.name = "PullRequestAssociationError";
    this.code = code;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isSha(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)
  );
}

function invalid(message: string): never {
  throw new PullRequestAssociationError("invalid-response", message);
}

function incomplete(message: string): never {
  throw new PullRequestAssociationError("incomplete-evidence", message);
}

function associationBase(value: unknown): { repository: string; branch: string } {
  if (
    !record(value) ||
    !record(value.base) ||
    typeof value.base.ref !== "string" ||
    !record(value.base.repo) ||
    typeof value.base.repo.full_name !== "string"
  )
    return invalid(
      "GitHub returned incomplete PR association evidence; collection cannot omit malformed entries.",
    );
  return { repository: value.base.repo.full_name, branch: value.base.ref };
}

function summary(value: unknown): {
  number: number;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  repository: string;
  branch: string;
} {
  const base = associationBase(value);
  if (
    !record(value) ||
    !integer(value.number) ||
    (value.state !== "open" && value.state !== "closed") ||
    !(value.merged_at === null || typeof value.merged_at === "string") ||
    !(value.merge_commit_sha === null || isSha(value.merge_commit_sha))
  ) {
    return invalid(
      "GitHub returned incomplete PR association evidence; collection cannot omit malformed entries.",
    );
  }
  return {
    number: value.number,
    mergedAt: value.state === "closed" ? value.merged_at : null,
    mergeCommitSha: value.merge_commit_sha,
    repository: base.repository,
    branch: base.branch,
  };
}

function matchesMergedSummary(
  item: ReturnType<typeof summary>,
  repository: string,
  branch: string,
  number: number,
): boolean {
  return (
    item.number === number &&
    item.repository.toLowerCase() === repository.toLowerCase() &&
    item.branch === branch &&
    Boolean(item.mergedAt) &&
    Boolean(item.mergeCommitSha)
  );
}

function pullAuthor(value: Record<string, unknown>) {
  const author = value.user;
  const authorId = record(author) && integer(author.id) ? author.id : null;
  const authorType =
    record(author) && typeof author.type === "string" ? author.type : "Unavailable";
  const login = record(author) && typeof author.login === "string" ? author.login : null;
  return {
    authorId,
    authorType,
    ...(author === null || (record(author) && typeof author.login === "string")
      ? { authorLogin: login }
      : {}),
  };
}

type PullMetadata = Record<string, unknown> & {
  id: number;
  title: string;
  body: string | null;
  updated_at: string;
  commits: number;
};
function hasPullMetadata(value: Record<string, unknown>): value is PullMetadata {
  return (
    integer(value.id) &&
    typeof value.title === "string" &&
    (value.body === null || typeof value.body === "string") &&
    typeof value.updated_at === "string" &&
    integer(value.commits)
  );
}

type PullReferences = Record<string, unknown> & {
  head: Record<string, unknown> & { sha: string; ref: string };
  base: Record<string, unknown> & { repo: Record<string, unknown> & { id: number } };
};
function hasPullReferences(value: Record<string, unknown>): value is PullReferences {
  return (
    record(value.head) &&
    isSha(value.head.sha) &&
    typeof value.head.ref === "string" &&
    record(value.base) &&
    record(value.base.repo) &&
    integer(value.base.repo.id)
  );
}
function hasPullAuthor(value: Record<string, unknown>): boolean {
  return (
    value.user === null ||
    (record(value.user) && integer(value.user.id) && typeof value.user.type === "string")
  );
}

function pullHeadRepositoryId(head: PullReferences["head"]): number | null {
  let headRepositoryId: number | null = null;
  if (head.repo !== null) {
    const headRepository = head.repo;
    if (!record(headRepository) || !integer(headRepository.id))
      return invalid("GitHub returned invalid PR head repository identity.");
    headRepositoryId = headRepository.id;
  }
  return headRepositoryId;
}

function hasValidPullDetail(
  value: Record<string, unknown>,
): value is PullMetadata & PullReferences {
  return (
    value.merged === true &&
    hasPullMetadata(value) &&
    hasPullReferences(value) &&
    hasPullAuthor(value)
  );
}

function capturePullEvidence(
  value: unknown,
  repository: string,
  branch: string,
  number: number,
): CapturedPullRequest {
  const item = summary(value);
  if (
    !record(value) ||
    !matchesMergedSummary(item, repository, branch, number) ||
    !item.mergedAt ||
    !item.mergeCommitSha ||
    !hasValidPullDetail(value)
  ) {
    return invalid(
      "GitHub did not return consistent merged-PR identity, metadata, or landing evidence.",
    );
  }
  const headRepositoryId = pullHeadRepositoryId(value.head);
  if (value.commits > 250)
    throw new PullRequestAssociationError(
      "collection-limit",
      `PR #${number} exceeds the 250-commit PR endpoint limit; collect complete evidence with a separately supported adapter before planning.`,
    );
  return {
    number,
    id: value.id,
    title: value.title,
    body: value.body ?? "",
    updatedAt: value.updated_at,
    mergedAt: item.mergedAt,
    mergeCommitSha: item.mergeCommitSha,
    commitCount: value.commits,
    headSha: value.head.sha,
    headRef: value.head.ref,
    headRepositoryId,
    baseRepositoryId: value.base.repo.id,
    ...pullAuthor(value),
  };
}

function captureStackBase(value: unknown, ref: string): StackBase {
  if (!record(value) || !record(value.base) || value.base.ref !== ref || !isSha(value.base.sha))
    return invalid("GitHub did not return the captured stack base ref and SHA.");
  return { ref, sha: value.base.sha };
}

function optionalBase(value: unknown, ref: string) {
  if (!record(value) || !record(value.base) || value.base.sha === undefined) return undefined;
  return captureStackBase(value, ref);
}

function githubTime(value: string) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return Number.NaN;
  const iso = new Date(time).toISOString();
  return value === iso || value === iso.replace(".000Z", "Z") ? time : Number.NaN;
}

function captureCommit(value: unknown): PullRequestCommitEvidence {
  if (
    !record(value) ||
    !isSha(value.sha) ||
    !record(value.commit) ||
    typeof value.commit.message !== "string" ||
    !Array.isArray(value.parents) ||
    !value.parents.every((parent: unknown) => record(parent) && isSha(parent.sha))
  ) {
    return invalid("GitHub returned incomplete original PR commit evidence.");
  }
  return {
    sha: value.sha,
    message: value.commit.message,
    parentShas: value.parents.map((parent: { sha: string }) => parent.sha),
  };
}

function completeAssociationPage(data: unknown, next: boolean): data is unknown[] {
  return Array.isArray(data) && data.length <= 100 && (!next || data.length === 100);
}

type AssociationRequest = {
  readonly repository: string;
  readonly releaseBranch: string;
  readonly localRepository: string;
  readonly range: PendingReleaseInspection;
  readonly token: string;
  readonly membershipOnly?: boolean;
};

function validCollectionRequest(request: AssociationRequest): boolean {
  return (
    /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_.-]+$/u.test(request.repository) &&
    request.repository.trim() === request.repository &&
    ![".", ".."].includes(request.repository.split("/")[1] ?? "") &&
    Boolean(request.releaseBranch.trim()) &&
    !/[\0\r\n]/u.test(request.releaseBranch) &&
    Boolean(request.token.trim()) &&
    request.range.baselineIsAncestor
  );
}

async function verifyRange(request: AssociationRequest): Promise<PendingReleaseInspection> {
  if (!validCollectionRequest(request)) {
    throw new PullRequestAssociationError(
      "invalid-input",
      "Supply a repository identity, release branch, read-only token, and a captured ancestral Git range.",
    );
  }
  const verified = await inspectPendingRelease(
    request.localRepository,
    request.range.baseline,
    request.range.sourceCommitSha,
  );
  if (
    verified.baseline.commitSha !== request.range.baseline.commitSha ||
    (verified.baseline.kind === "tag" &&
      request.range.baseline.kind === "tag" &&
      verified.baseline.objectSha !== request.range.baseline.objectSha) ||
    JSON.stringify(verified.commitShas) !== JSON.stringify(request.range.commitShas.toSorted())
  ) {
    throw new PullRequestAssociationError(
      "invalid-input",
      "The supplied baseline or commit set does not match the captured local range; inspect it again before collection.",
    );
  }
  if (verified.commitShas.length > 1000)
    throw new PullRequestAssociationError(
      "collection-limit",
      "Collection supports at most 1000 range commits; use an explicitly reviewed baseline rather than silently truncating history.",
    );
  return verified;
}

export async function collectMergedPullRequests(
  request: AssociationRequest,
  read: GitHubRead = fetch,
): Promise<PullRequestAssociation> {
  const verified = await verifyRange(request);
  const inRange = new Set(verified.commitShas);
  const apiBase = `https://api.github.com/repos/${request.repository.split("/").map(encodeURIComponent).join("/")}`;
  const signal = AbortSignal.timeout(300_000);
  const deadline = Date.now() + 300_000;
  let requests = 0;
  const boundedRead: GitHubRead = async (url, options) => {
    if (++requests > 2000 || Date.now() >= deadline)
      throw new PullRequestAssociationError(
        "collection-limit",
        "Collection exceeded its 2000-request or five-minute budget; no partial association is usable.",
      );

    return read(url, {
      ...options,
      signal: AbortSignal.any([signal, ...(options.signal ? [options.signal] : [])]),
    });
  };
  async function get(path: string) {
    try {
      return await readGitHubJson(`${apiBase}${path}`, request.token, boundedRead, signal);
    } catch (error) {
      if (error instanceof GitHubReadError)
        throw new PullRequestAssociationError("github-read-failed", error.message);
      throw error;
    }
  }
  function capturePull(value: unknown, repository: string, branch: string, number: number) {
    const evidence = capturePullEvidence(value, repository, branch, number);
    if (!request.membershipOnly) return evidence;
    // Promotion rechecks ownership while rendering from the reviewed PR text.
    return { ...evidence, title: "", body: "", updatedAt: "", authorLogin: null };
  }
  const pulls = new Map<number, CapturedPullRequest>();
  const associations = new Map<string, readonly number[]>();
  type StackLink = { number: number; branch: string; landing: string };
  const stackLinks = new Map<string, readonly StackLink[]>();
  const releasePullBases = new Map<number, StackBase>();
  const commits = new Map<string, GitCommitEvidence>();
  const originalTrees = new Map<string, string>();
  async function local(sha: string): Promise<GitCommitEvidence> {
    const cached = commits.get(sha);
    if (cached) return cached;
    const result = await inspectCommit(request.localRepository, sha);
    commits.set(sha, result);
    return result;
  }
  async function originalTree(sha: string): Promise<string> {
    const cached = originalTrees.get(sha);
    if (cached) return cached;
    const { data } = await get(`/git/commits/${sha}`);
    if (!record(data) || data.sha !== sha || !record(data.tree) || !isSha(data.tree.sha))
      return invalid("GitHub returned invalid commit tree evidence.");
    originalTrees.set(sha, data.tree.sha);
    return data.tree.sha;
  }
  function rejectReservedPull(pull: CapturedPullRequest) {
    if (
      pull.authorType === "Bot" &&
      pull.headRepositoryId === pull.baseRepositoryId &&
      isReserved(pull.headRef)
    )
      throw new PullRequestAssociationError(
        "automation-unverified",
        `PR #${pull.number} claims the release automation branch without independently trusted, freshly verified approval; do not exclude it by bot name or title.`,
      );
  }
  async function releasePull(item: ReturnType<typeof summary>) {
    const existing = pulls.get(item.number);
    if (existing) return existing;
    const detail = (await get(`/pulls/${item.number}`)).data;
    const pull = capturePull(detail, request.repository, request.releaseBranch, item.number);
    pulls.set(item.number, pull);
    const base = optionalBase(detail, item.branch);
    if (base) releasePullBases.set(item.number, base);
    return pull;
  }
  async function candidates(commitSha: string): Promise<readonly number[]> {
    const cached = associations.get(commitSha);
    if (cached) return cached;
    const found = new Set<number>();
    const seen = new Set<number>();
    const shared: StackLink[] = [];
    async function addCandidate(value: unknown) {
      const item = summary(value);
      if (seen.has(item.number))
        invalid("GitHub repeated a PR within paginated commit associations.");
      seen.add(item.number);
      if (
        !item.mergedAt ||
        !item.mergeCommitSha ||
        item.repository.toLowerCase() !== request.repository.toLowerCase() ||
        !inRange.has(item.mergeCommitSha)
      )
        return;
      shared.push({ number: item.number, branch: item.branch, landing: item.mergeCommitSha });
      if (item.branch !== request.releaseBranch) return;
      const pull = await releasePull(item);
      if (pull.mergeCommitSha !== item.mergeCommitSha)
        throw new PullRequestAssociationError(
          "metadata-changed",
          `PR #${item.number} landing evidence changed during collection; retry explicitly.`,
        );
      rejectReservedPull(pull);
      found.add(item.number);
    }
    for (let page = 1; ; page += 1) {
      const response = await get(`/commits/${commitSha}/pulls?per_page=100&page=${page}`);
      if (!completeAssociationPage(response.data, response.next))
        invalid("GitHub PR association pagination is inconsistent.");
      for (const value of response.data) await addCandidate(value);
      if (!response.next) break;
      if (page === 10)
        throw new PullRequestAssociationError(
          "collection-limit",
          "Commit association pagination exceeds ten pages; no partial association is usable.",
        );
    }
    const result = [...found].toSorted((a, b) => a - b);
    if (result.length > 1)
      throw new PullRequestAssociationError(
        "ambiguous-association",
        `Commit ${commitSha} has multiple qualifying merged PRs: ${result.join(", ")}. Resolve the association before planning.`,
      );
    associations.set(commitSha, result);
    if (shared.length > 0) stackLinks.set(commitSha, shared);
    return result;
  }
  for (const commitSha of verified.commitShas) await candidates(commitSha);

  async function originalCommits(
    pull: CapturedPullRequest,
  ): Promise<readonly PullRequestCommitEvidence[]> {
    const result: PullRequestCommitEvidence[] = [];
    const seen = new Set<string>();
    for (let page = 1; result.length < pull.commitCount; page += 1) {
      const response = await get(`/pulls/${pull.number}/commits?per_page=100&page=${page}`);
      if (
        !Array.isArray(response.data) ||
        response.data.length !== Math.min(100, pull.commitCount - result.length)
      )
        invalid(`PR #${pull.number} commit pagination is incomplete.`);
      for (const value of response.data) {
        const commit = captureCommit(value);
        if (seen.has(commit.sha))
          invalid(`PR #${pull.number} has duplicate original commit evidence.`);
        seen.add(commit.sha);
        result.push(commit);
      }
      if (response.next !== result.length < pull.commitCount)
        invalid(`PR #${pull.number} commit pagination disagrees with its captured count.`);
    }
    if (result.at(-1)?.sha !== pull.headSha)
      throw new PullRequestAssociationError(
        "incomplete-evidence",
        `PR #${pull.number} original commit evidence does not end at its captured head.`,
      );
    return result;
  }

  async function stack(
    root: CapturedPullRequest,
    landing: GitCommitEvidence,
  ): Promise<readonly AssociatedPullRequest[]> {
    const label = `PR #${root.number} shared landing ${landing.sha}`;
    try {
      const [parent, finalHead] = landing.parentShas;
      if (!parent || !finalHead) return incomplete("Missing merge parents.");
      async function stackGraph(baseParent: string): Promise<Map<string, GitCommitEvidence>> {
        let current = verified.sourceCommitSha;
        while (inRange.has(current) && current !== landing.sha) {
          current = (await local(current)).parentShas[0] ?? "";
        }
        if (current !== landing.sha)
          return incomplete(
            "Landing is outside the captured release branch's first-parent history.",
          );

        const footprint = await inspectPendingRelease(
          request.localRepository,
          { kind: "bootstrap", commitSha: baseParent },
          landing.sha,
        );
        const graph = new Map<string, GitCommitEvidence>();
        for (const sha of footprint.commitShas) {
          if (!inRange.has(sha))
            throw new PullRequestAssociationError(
              "partial-membership",
              `Git footprint crosses the ${verified.baseline.kind === "tag" ? "tagged" : "bootstrap"} baseline at commit ${sha}.`,
            );
          graph.set(sha, await local(sha));
        }

        return graph;
      }
      const graph = await stackGraph(parent);

      async function stackMembers() {
        const rootBase = releasePullBases.get(root.number);
        if (!rootBase)
          return incomplete("GitHub did not return the release-branch PR's captured base SHA.");
        const members = [
          {
            ...root,
            stackBase: rootBase,
            originalCommits: await originalCommits(root),
          },
        ];
        const seen = new Set([root.number]);
        async function findNext(
          preceding: (typeof members)[number],
          branch: string,
        ): Promise<number | undefined> {
          let nextNumber: number | undefined;
          function consider(value: unknown) {
            const item = summary(value);
            if (!item.mergedAt || item.mergeCommitSha !== landing.sha) return;
            if (
              item.branch !== branch ||
              item.repository.toLowerCase() !== request.repository.toLowerCase() ||
              nextNumber !== undefined ||
              seen.has(item.number)
            )
              throw new PullRequestAssociationError(
                "ambiguous-association",
                `Conflicting stack continuation PR #${item.number} after PR #${preceding.number}.`,
              );
            nextNumber = item.number;
          }
          for (let page = 1; ; page += 1) {
            const response = await get(
              `/pulls?state=closed&base=${encodeURIComponent(branch)}&per_page=100&page=${page}`,
            );
            if (!completeAssociationPage(response.data, response.next))
              return incomplete(`Incomplete stacked PR listing after PR #${preceding.number}.`);
            for (const value of response.data) consider(value);
            if (!response.next) break;
            if (page === 10)
              throw new PullRequestAssociationError(
                "collection-limit",
                `Stacked PR listing after PR #${preceding.number} exceeds ten pages.`,
              );
          }
          return nextNumber;
        }
        let preceding = members[0];
        while (preceding && preceding.headSha !== finalHead) {
          const branch = preceding.headRef;
          const nextNumber = await findNext(preceding, branch);
          if (nextNumber === undefined)
            return incomplete(
              `PR #${preceding.number} has no corroborating continuation to Git head ${finalHead}.`,
            );
          const value = (await get(`/pulls/${nextNumber}`)).data;
          const pull = capturePull(value, request.repository, branch, nextNumber);
          const stackBase = captureStackBase(value, branch);
          if (
            pull.mergeCommitSha !== landing.sha ||
            stackBase.sha !== preceding.headSha ||
            !graph.has(pull.headSha) ||
            pull.headSha === landing.sha ||
            members.some((member) => member.headSha === pull.headSha)
          )
            return incomplete(
              `PR #${nextNumber} has contradictory landing, base or head evidence.`,
            );
          seen.add(nextNumber);
          preceding = { ...pull, stackBase, originalCommits: await originalCommits(pull) };
          members.push(preceding);
        }

        return members;
      }
      const members = await stackMembers();

      function assignMembers(): Map<number, GitCommitEvidence[]> {
        const assigned = stackedLandingOwners(
          landing,
          request.releaseBranch,
          members,
          graph,
          incomplete,
        );
        const memberBases = new Map(members.map((pull) => [pull.number, pull.stackBase.ref]));
        const landed = new Map<number, GitCommitEvidence[]>(
          members.map((pull) => [pull.number, []]),
        );
        for (const commit of graph.values()) {
          const owner = assigned.get(commit.sha);
          const ownedCommits = owner === undefined ? undefined : landed.get(owner);
          if (!ownedCommits) return incomplete(`Commit ${commit.sha} has no owner.`);

          const linked = stackLinks.get(commit.sha) ?? [];
          const competing = linked.find(({ number, branch, landing: reportedLanding }) => {
            const base = memberBases.get(number);
            return reportedLanding === landing.sha
              ? base !== branch
              : base !== undefined || branch === request.releaseBranch;
          });
          if (competing)
            throw new PullRequestAssociationError(
              "ambiguous-association",
              `PR #${competing.number} has an unrelated association for commit ${commit.sha}.`,
            );
          if (
            commit.parentShas.length < 2 &&
            !linked.some(({ number }) => number === root.number || number === owner)
          )
            return incomplete(
              `PR #${owner} lacks GitHub association evidence for commit ${commit.sha}.`,
            );
          ownedCommits.push(commit);
        }

        return landed;
      }
      const landed = assignMembers();

      return members.map((pull) => ({
        ...pull,
        url: `https://github.com/${request.repository}/pull/${pull.number}`,
        landingKind: "merge",
        landedCommits: landed.get(pull.number) ?? [],
      }));
    } catch (error) {
      if (error instanceof PullRequestAssociationError)
        throw new PullRequestAssociationError(error.code, `${label}: ${error.message}`);
      throw error;
    }
  }

  const result: AssociatedPullRequest[] = [];
  const owners = new Map<string, number>();
  const overlappingMerges = new Set<number>();
  async function collectSharedLanding(pull: CapturedPullRequest, landing: GitCommitEvidence) {
    for (const member of await stack(pull, landing)) {
      if (member.authorType === "Bot" && isReserved(member.headRef))
        throw new PullRequestAssociationError(
          "automation-unverified",
          `PR #${member.number} shared landing ${landing.sha} includes the reserved automation branch.`,
        );
      for (const commit of member.landedCommits) {
        if (owners.has(commit.sha))
          throw new PullRequestAssociationError(
            "ambiguous-association",
            `PR #${member.number} shared landing ${landing.sha} overlaps an existing owner at ${commit.sha}.`,
          );
        owners.set(commit.sha, member.number);
      }
      result.push(member);
    }
  }
  async function mergeLanding(
    pull: CapturedPullRequest,
    landing: GitCommitEvidence,
    original: readonly PullRequestCommitEvidence[],
  ) {
    const [parent, head] = landing.parentShas;
    if (!parent || head !== pull.headSha)
      throw new PullRequestAssociationError(
        "incomplete-evidence",
        `PR #${pull.number} merge parents do not match its captured head.`,
      );
    const footprint = await inspectPendingRelease(
      request.localRepository,
      { kind: "bootstrap", commitSha: parent },
      landing.sha,
    );
    const evidence: GitCommitEvidence[] = [];
    for (const commitSha of footprint.commitShas) evidence.push(await local(commitSha));

    const introduced = footprint.commitShas.filter((sha) => sha !== landing.sha);
    const originals = new Set(original.map((commit) => commit.sha));
    if (!introduced.includes(head) || introduced.some((sha) => !originals.has(sha)))
      throw new PullRequestAssociationError(
        "incomplete-evidence",
        `PR #${pull.number} original commits do not account for the complete merge footprint.`,
      );
    // PR number order need not match landing order. Check any extras only once every
    // commit in the release range has a unique owner and the local graph is complete.
    if (originals.size !== introduced.length) overlappingMerges.add(pull.number);
    return evidence;
  }
  async function linearLanding(
    pull: CapturedPullRequest,
    landing: GitCommitEvidence,
    original: readonly PullRequestCommitEvidence[],
  ) {
    const chain: GitCommitEvidence[] = [];
    let current = landing;
    for (;;) {
      if (current.parentShas.length !== 1 || chain.length === 250)
        throw new PullRequestAssociationError(
          "incomplete-evidence",
          `PR #${pull.number} has an unsupported or incomplete linear landing sequence.`,
        );
      chain.push(current);
      const parent = current.parentShas[0];
      if (!parent || !(await candidates(parent)).includes(pull.number)) break;
      current = await local(parent);
    }
    if (chain.length !== 1 && chain.length !== original.length)
      throw new PullRequestAssociationError(
        "incomplete-evidence",
        `PR #${pull.number} rewritten landing sequence does not account for its original commit count.`,
      );

    return chain.toSorted((a, b) => (a.sha < b.sha ? -1 : a.sha > b.sha ? 1 : 0));
  }
  async function recordLandingOwners(
    pull: CapturedPullRequest,
    landed: readonly GitCommitEvidence[],
  ) {
    for (const commit of landed) {
      if (!inRange.has(commit.sha))
        throw new PullRequestAssociationError(
          "partial-membership",
          `PR #${pull.number} crosses the captured baseline at commit ${commit.sha}; select a complete PR boundary.`,
        );
      if (owners.has(commit.sha))
        throw new PullRequestAssociationError(
          "ambiguous-association",
          `Commit ${commit.sha} belongs to overlapping PR landing footprints.`,
        );
      const linked = await candidates(commit.sha);
      if (
        (linked.length === 0 && commit.parentShas.length < 2) ||
        (linked.length > 0 && !linked.includes(pull.number))
      )
        throw new PullRequestAssociationError(
          "incomplete-evidence",
          `PR #${pull.number} lacks unique association evidence for introduced commit ${commit.sha}.`,
        );
      owners.set(commit.sha, pull.number);
    }
  }
  async function collectLandings() {
    for (const pull of [...pulls.values()].toSorted((a, b) => a.number - b.number)) {
      const landing = await local(pull.mergeCommitSha);
      let landed: readonly GitCommitEvidence[];
      let landingKind: "merge" | "linear";
      if (landing.parentShas.length === 2 && landing.parentShas[1] !== pull.headSha) {
        await collectSharedLanding(pull, landing);
        continue;
      }
      const original = await originalCommits(pull);
      if (landing.parentShas.length === 2) {
        landed = await mergeLanding(pull, landing, original);
        landingKind = "merge";
      } else if (landing.parentShas.length === 1) {
        landed = await linearLanding(pull, landing, original);
        landingKind = "linear";
      } else {
        throw new PullRequestAssociationError(
          "incomplete-evidence",
          `PR #${pull.number} has an unsupported landing parent structure.`,
        );
      }
      await recordLandingOwners(pull, landed);
      result.push({
        ...pull,
        url: `https://github.com/${request.repository}/pull/${pull.number}`,
        landingKind,
        originalCommits: original,
        landedCommits: landed,
      });
    }
  }
  await collectLandings();
  if (
    result.filter((pull) => !pull.stackBase || pull.stackBase.ref === request.releaseBranch)
      .length !== pulls.size
  )
    throw new PullRequestAssociationError(
      "incomplete-evidence",
      "Landing boundary discovery introduced additional PR candidates; resolve the overlapping evidence before planning.",
    );

  async function firstParentHistory() {
    const firstParents: GitCommitEvidence[] = [];
    let sha: string | undefined = verified.sourceCommitSha;
    while (sha && inRange.has(sha)) {
      const commit = await local(sha);
      firstParents.push(commit);
      sha = commit.parentShas[0];
    }

    return firstParents;
  }
  async function collectSquashStacks() {
    if (
      [...stackLinks].some(([sha, links]) =>
        links.some((link) => link.branch !== request.releaseBranch && link.landing === sha),
      )
    ) {
      const firstParents = await firstParentHistory();

      const byNumber = new Map(result.map((pull) => [pull.number, pull]));
      async function squashMember(
        continuation: StackLink,
        preceding: AssociatedPullRequest,
        parent: string,
        landing: GitCommitEvidence,
      ): Promise<AssociatedPullRequest> {
        const value = (await get(`/pulls/${continuation.number}`)).data;
        const pull = capturePull(
          value,
          request.repository,
          continuation.branch,
          continuation.number,
        );
        const fail = (message: string): never =>
          incomplete(`PR #${pull.number} stack squash landing ${landing.sha}: ${message}.`);
        if (pull.mergeCommitSha !== landing.sha)
          throw new PullRequestAssociationError(
            "metadata-changed",
            `PR #${pull.number} landing evidence changed during collection; retry explicitly.`,
          );
        if (pull.authorType === "Bot" && isReserved(pull.headRef))
          throw new PullRequestAssociationError(
            "automation-unverified",
            `PR #${pull.number} claims protected release automation in a stack squash.`,
          );

        const base = captureStackBase(value, continuation.branch);
        const member: AssociatedPullRequest = {
          ...pull,
          url: `https://github.com/${request.repository}/pull/${pull.number}`,
          landingKind: "linear",
          originalCommits: await originalCommits(pull),
          landedCommits: [landing],
          squashStack: {
            base,
            originalBaseTree: await originalTree(base.sha),
            originalHeadTree: await originalTree(pull.headSha),
            landedBaseTree: await inspectCommitTreeSha(request.localRepository, parent),
            landedHeadTree: await inspectCommitTreeSha(request.localRepository, landing.sha),
          },
        };
        validateSquashStackMember(member, preceding, request.releaseBranch, fail);
        return member;
      }
      function precedingSquashPull(parent: string): AssociatedPullRequest | undefined {
        const precedingNumber = owners.get(parent);
        const preceding = precedingNumber === undefined ? undefined : byNumber.get(precedingNumber);
        if (
          !preceding ||
          preceding.stackBase ||
          preceding.landingKind !== "linear" ||
          preceding.landedCommits.length !== 1
        )
          return undefined;
        return preceding;
      }
      async function collectSquashLanding(landing: GitCommitEvidence) {
        const [parent] = landing.parentShas;
        if (!parent || landing.parentShas.length !== 1) return;
        const preceding = precedingSquashPull(parent);
        if (!preceding) return;
        const exact = (stackLinks.get(landing.sha) ?? []).filter(
          (link) => link.landing === landing.sha,
        );
        const continuation = exact.find(
          (link) => link.branch !== request.releaseBranch && link.branch === preceding.headRef,
        );
        if (!continuation) return;
        if (exact.length !== 1 || owners.has(landing.sha) || byNumber.has(continuation.number))
          throw new PullRequestAssociationError(
            "ambiguous-association",
            `PR #${continuation.number} has competing ownership for stack landing ${landing.sha}.`,
          );

        const member = await squashMember(continuation, preceding, parent, landing);
        result.push(member);
        byNumber.set(member.number, member);
        owners.set(landing.sha, member.number);
      }
      for (const landing of firstParents.toReversed()) {
        await collectSquashLanding(landing);
      }
    }
  }
  await collectSquashStacks();

  for (const id of verified.commitShas) {
    if (!owners.has(id))
      throw new PullRequestAssociationError(
        "unassociated-commit",
        `Commit ${id} has no verified merged PR landing.`,
      );
  }

  function verifyOriginal(number: number, original: PullRequestCommitEvidence) {
    const git = commits.get(original.sha);
    if (
      !git ||
      git.message.trimEnd() !== original.message.trimEnd() ||
      JSON.stringify(git.parentShas) !== JSON.stringify(original.parentShas)
    )
      incomplete(`PR #${number} has contradictory original evidence for commit ${original.sha}.`);
  }

  async function verifyOverlappingMerges() {
    if (!overlappingMerges.size) return;
    const history = await firstParentHistory();
    if (history.at(-1)?.parentShas[0] !== verified.baseline.commitSha)
      incomplete("Overlapping merge verification requires a first-parent release boundary.");

    const branch = [...history.map(({ sha }) => sha), verified.baseline.commitSha];
    const releasePullsByNumber = new Map(
      result.filter(({ number }) => pulls.has(number)).map((pull) => [pull.number, pull]),
    );

    function originalRange(pull: AssociatedPullRequest) {
      const base = releasePullBases.get(pull.number);
      const landingIndex = branch.indexOf(pull.mergeCommitSha);
      const baseIndex = base ? branch.indexOf(base.sha) : -1;
      if (!base || landingIndex < 0 || baseIndex <= landingIndex)
        incomplete(`PR #${pull.number} lacks an earlier base on the release branch.`);

      // GitHub may retain the original base even after a dependency lands on main.
      // Reconstruct base..head and the intervening landings on the first-parent chain.
      const excluded = ancestors(base.sha, commits);
      const expected = new Set(
        [...ancestors(pull.headSha, commits)].filter(
          (sha) => inRange.has(sha) && !excluded.has(sha),
        ),
      );
      const earlier = new Set(branch.slice(landingIndex + 1, baseIndex));
      return { expected, earlier };
    }

    function verifyEarlierOwner(
      pull: AssociatedPullRequest,
      sha: string,
      earlier: ReadonlySet<string>,
    ) {
      const owner = owners.get(sha);
      if (owner === pull.number) return;
      const prior = owner === undefined ? undefined : releasePullsByNumber.get(owner);
      if (
        !prior ||
        prior.baseRepositoryId !== pull.baseRepositoryId ||
        associations.get(sha)?.[0] !== prior.number ||
        !earlier.has(prior.mergeCommitSha)
      )
        incomplete(`PR #${pull.number} lacks an earlier verified landing for commit ${sha}.`);

      // Rewritten landings may have different original IDs. Any matching record
      // must independently agree with the same local Git object.
      const shared = prior.originalCommits.find((commit) => commit.sha === sha);
      if (shared) verifyOriginal(prior.number, shared);
    }

    function verifyMerge(pull: AssociatedPullRequest) {
      const { expected, earlier } = originalRange(pull);
      for (const original of pull.originalCommits) {
        const { sha } = original;
        if (!expected.delete(sha))
          incomplete(`PR #${pull.number} claims commit ${sha} outside its original history.`);
        verifyOriginal(pull.number, original);
        verifyEarlierOwner(pull, sha, earlier);
      }
      if (expected.size)
        incomplete(`PR #${pull.number} omits original commit ${expected.values().next().value}.`);
    }

    for (const pull of result) {
      if (overlappingMerges.has(pull.number)) verifyMerge(pull);
    }
  }
  await verifyOverlappingMerges();

  async function stableMetadata(pull: CapturedPullRequest, base: StackBase | undefined) {
    async function readMetadata() {
      const branch = base?.ref ?? request.releaseBranch;
      const value = (await get(`/pulls/${pull.number}`)).data;
      const current = capturePull(value, request.repository, branch, pull.number);
      if (optionalBase(value, branch)?.sha !== base?.sha) return null;
      return current;
    }

    const current = await readMetadata();
    if (!current || !isDeepStrictEqual({ ...current, updatedAt: pull.updatedAt }, pull))
      return false;
    if (current.updatedAt === pull.updatedAt) return true;

    // GitHub can advance updated_at without changing release inputs. Confirm
    // that exact observation once, retaining the original captured evidence.
    return (
      githubTime(current.updatedAt) > githubTime(pull.updatedAt) &&
      isDeepStrictEqual(await readMetadata(), current)
    );
  }

  async function verifyStackMetadata() {
    for (const member of result) {
      const {
        stackBase,
        squashStack,
        url: _url,
        landingKind: _landingKind,
        originalCommits: _original,
        landedCommits: _landed,
        ...pull
      } = member;
      const base = stackBase ?? squashStack?.base;
      if (!base) continue;
      if (!(await stableMetadata(pull, base)))
        throw new PullRequestAssociationError(
          "metadata-changed",
          `PR #${pull.number} stack landing ${pull.mergeCommitSha}: stack metadata changed during collection.`,
        );
    }
  }
  await verifyStackMetadata();

  async function verifyReleaseMetadata() {
    for (const pull of pulls.values()) {
      if (result.some((member) => member.number === pull.number && member.stackBase)) continue;
      if (!(await stableMetadata(pull, releasePullBases.get(pull.number))))
        throw new PullRequestAssociationError(
          "metadata-changed",
          `PR #${pull.number} metadata changed during collection; retry explicitly rather than mixing snapshots.`,
        );
    }
  }
  await verifyReleaseMetadata();

  return {
    repository: request.repository,
    releaseBranch: request.releaseBranch,
    range: request.range,
    pullRequests: result.toSorted((a, b) => a.number - b.number),
  };
}
