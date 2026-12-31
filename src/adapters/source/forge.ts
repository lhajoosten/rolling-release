import { decideForgeWrite } from "../../domain/forge/write-policy.ts";
import { isFullGitObjectId } from "../../domain/git/object-id.ts";
import type {
  ForgeCapabilities,
  ForgeCommit,
  ForgeOperationDecision,
  ForgePage,
  ForgePullRequest,
  ForgePullRequestSummary,
  ForgePullState,
  ForgeRelease,
  ForgeRepository,
  ForgeWriteRequest,
} from "../../domain/forge/model.ts";
import type {
  ForgeReadFailureReason,
  ForgeReadResult,
  SourceForgePort,
} from "../../ports/forge.ts";
import { createMonotonicClock, readSourceResponse, SourceReadBudgetError } from "./http.ts";
import {
  cursor,
  oid,
  parseCommit,
  parseCommitFields,
  parsePullMetadata,
  parseRelease,
  parseRepository,
  positiveInteger,
  record,
  SourceRecordError,
  type SourceCommitFields,
  type SourcePullMetadata,
} from "./records.ts";

const defaultBaseUrl = "https://source.tanstack.com/api/v1/";
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const maximumPages = 100;
const maximumRecords = 10_000;

const readOnlyCapabilities: ForgeCapabilities = {
  readRepository: true,
  readPullRequests: true,
  readCommits: true,
  readReleases: true,
  createDraft: false,
  publishRelease: false,
  editPullRequest: false,
  closePullRequest: false,
  namespaceOperations: false,
};

export interface SourceForgeOptions {
  readonly repository: string;
  readonly token?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly pause?: (milliseconds: number) => Promise<unknown>;
  readonly budgetMs?: number;
  readonly timeoutMs?: number;
  readonly jitter?: boolean;
  readonly random?: () => number;
  readonly now?: () => number;
}

function validRepository(repository: string): boolean {
  return repositoryPattern.test(repository) && !/[\r\n]/u.test(repository);
}

function allowedProtocol(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

function safeApiEndpoint(url: URL): boolean {
  return (
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (url.pathname === "/api/v1" || url.pathname === "/api/v1/")
  );
}

function normalizeBaseUrl(value: string): string {
  const url = URL.parse(value);
  if (!url || !allowedProtocol(url) || !safeApiEndpoint(url))
    throw new Error(
      "Source base URL must be an HTTPS /api/v1 endpoint (loopback HTTP is allowed for local fixtures).",
    );
  return `${url.origin}/api/v1/`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel();
}

async function cancelUnauthorized(response: Response): Promise<boolean> {
  if (response.status !== 401 && response.status !== 403) return false;
  await cancelBody(response);
  return true;
}

type JsonRead = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

async function readJson(response: Response): Promise<JsonRead> {
  try {
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false };
  }
}

function failure<T>(reason: ForgeReadFailureReason): ForgeReadResult<T> {
  return { ok: false, reason };
}

function sameOids(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameCommit(left: ForgeCommit, right: ForgeCommit): boolean {
  return (
    left.repository === right.repository &&
    left.sha === right.sha &&
    left.tree === right.tree &&
    sameOids(left.parents, right.parents) &&
    left.subject === right.subject &&
    left.authorName === right.authorName &&
    left.authorEmail === right.authorEmail
  );
}

function matchesCommitFields(commit: ForgeCommit, fields: SourceCommitFields): boolean {
  return (
    commit.subject === fields.subject &&
    commit.authorName === fields.authorName &&
    commit.authorEmail === fields.authorEmail &&
    sameOids(commit.parents, fields.parents)
  );
}

function commitFromFields(repository: string, fields: SourceCommitFields): ForgeCommit {
  if (fields.tree === null) throw new SourceRecordError("commit.tree is missing");
  return {
    repository,
    sha: fields.sha,
    tree: fields.tree,
    parents: fields.parents,
    subject: fields.subject,
    authorName: fields.authorName,
    authorEmail: fields.authorEmail,
  };
}

interface CommitListPage {
  readonly baseSha: string;
  readonly headSha: string;
  readonly mergeBaseSha: string;
  readonly entries: readonly SourceCommitFields[];
  readonly next: string | null;
}

interface CommitListResult {
  readonly mergeBaseSha: string;
  readonly commits: readonly ForgeCommit[];
}

function finishCommitList(
  commits: ReadonlyMap<string, ForgeCommit>,
  head: string,
  mergeBaseSha: string,
): ForgeReadResult<CommitListResult> {
  if (!commits.has(head)) return failure("invalid");
  return { ok: true, value: { mergeBaseSha, commits: [...commits.values()] } };
}

function sameCommitPage(first: CommitListPage, current: CommitListPage): boolean {
  return (
    first.mergeBaseSha === current.mergeBaseSha &&
    first.baseSha === current.baseSha &&
    first.headSha === current.headSha
  );
}

function parseCommitListPage(value: unknown, repository: string, head: string): CommitListPage {
  const data = record(value, "pullRequestCommits");
  if (data.available !== true || data.unavailable !== null || data.tooLarge !== null)
    throw new SourceRecordError("pull request commits are incomplete");
  if (data.commitsTruncated !== false)
    throw new SourceRecordError("pull request commits are truncated");

  const headSha = oid(data.headSha, "pullRequestCommits.headSha");
  if (headSha !== head) throw new SourceRecordError("pull request head does not match");

  const baseSha = oid(data.baseSha, "pullRequestCommits.baseSha");
  const mergeBaseSha = oid(data.mergeBaseSha, "pullRequestCommits.mergeBaseSha");
  if (!Array.isArray(data.commits))
    throw new SourceRecordError("pullRequestCommits.commits must be an array");
  if (data.commits.length > maximumRecords)
    throw new SourceRecordError("pull request commit page is too large");

  const entries = data.commits.map((item) => parseCommitFields(item, repository));
  const next = data.next === undefined ? null : cursor(data.next, "pullRequestCommits.next");
  return { baseSha, headSha, mergeBaseSha, entries, next };
}

function summaryFromMetadata(
  metadata: SourcePullMetadata,
  repository: string,
): ForgePullRequestSummary {
  return {
    number: metadata.number,
    state: metadata.state,
    draft: metadata.draft,
    author: metadata.author,
    base: {
      repository,
      kind: "branch",
      name: metadata.base,
      sha: metadata.baseSha,
      tree: null,
    },
    head: {
      repository: metadata.headRepo,
      kind: "branch",
      name: metadata.head,
      sha: metadata.headSha,
      tree: null,
    },
  };
}

function matchesImmutableListItem(
  listItem: Record<string, unknown>,
  metadata: SourcePullMetadata,
): boolean {
  const fields = [
    "base",
    "baseSha",
    "head",
    "headRepo",
    "headSha",
    "author",
    "state",
    "draft",
  ] as const;
  return fields.every(
    (field) => !Object.hasOwn(listItem, field) || listItem[field] === metadata[field],
  );
}

function parseReleases(raw: unknown): ForgeReadResult<ForgePage<ForgeRelease>> {
  const data = record(raw, "releasePage");
  if (!Array.isArray(data.releases) || data.releases.length > maximumRecords)
    throw new SourceRecordError("releasePage.releases must be a bounded array");
  const next = cursor(data.next, "releasePage.next");
  const releases = new Map<string, ForgeRelease>();
  const releaseTags = new Map<string, ForgeRelease>();
  for (const item of data.releases) {
    const release = parseRelease(item);
    const existing = releases.get(release.id);
    if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(release))
      return failure("invalid");
    const tagged = releaseTags.get(release.tag);
    if (tagged !== undefined && JSON.stringify(tagged) !== JSON.stringify(release))
      return failure("invalid");
    releases.set(release.id, release);
    releaseTags.set(release.tag, release);
  }
  return { ok: true, value: { items: [...releases.values()], next } };
}

async function confirmsCommit(response: Response, sha: string): Promise<boolean> {
  const json = await readJson(response);
  return json.ok && isRecord(json.value) && json.value.sha === sha;
}

const repositoryPath = (repository: string): string => {
  if (!validRepository(repository))
    throw new Error("Source repository must be an exact owner/name value.");
  return `repos/${repository}`;
};

function sourceTransport(options: SourceForgeOptions) {
  const base = normalizeBaseUrl(options.baseUrl ?? defaultBaseUrl);
  const fetcher = options.fetch ?? fetch;
  const pause = options.pause;
  const now = createMonotonicClock(options.now);
  const random = options.random ?? Math.random;
  const budgetMs = options.budgetMs ?? 30_000;
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isFinite(budgetMs) || budgetMs <= 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error("Source read budget and timeout must be positive");
  const deadline = now() + budgetMs;
  const remaining = () => Math.max(0, deadline - now());

  const request = (path: string) => {
    const url = base + path;
    const budget = remaining();
    if (budget <= 0) throw new SourceReadBudgetError("Source read budget exceeded");
    return readSourceResponse(
      () => {
        const callBudget = remaining();
        if (callBudget <= 0) throw new SourceReadBudgetError("Source read budget exceeded");
        return fetcher(url, {
          method: "GET",
          headers: {
            accept: "application/json",
            ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          },
          redirect: "error",
          signal: AbortSignal.timeout(Math.max(1, Math.floor(Math.min(timeoutMs, callBudget)))),
        });
      },
      {
        ...(pause === undefined ? {} : { pause }),
        budgetMs: budget,
        jitter: options.jitter ?? true,
        random,
        now,
        parseJson: true,
      },
    );
  };

  const readResponse = async (path: string): Promise<ForgeReadResult<Response>> => {
    let response: Response;
    try {
      response = await request(path);
    } catch (error) {
      if (error instanceof SourceReadBudgetError) return failure("budget-exceeded");
      return failure("unavailable");
    }
    if (await cancelUnauthorized(response)) return failure("unauthenticated");
    return { ok: true, value: response };
  };
  const readRaw = async (path: string): Promise<ForgeReadResult<unknown>> => {
    const result = await readResponse(path);
    if (!result.ok) return failure(result.reason);
    const response = result.value;
    if (response.status !== 200) {
      await cancelBody(response);
      return failure("unavailable");
    }
    const json = await readJson(response);
    return json.ok ? { ok: true, value: json.value } : failure("unavailable");
  };

  const readParsed = async <T>(
    path: string,
    parser: (value: unknown) => T,
  ): Promise<ForgeReadResult<T>> => {
    const result = await readRaw(path);
    if (!result.ok) return failure(result.reason);
    try {
      return { ok: true, value: parser(result.value) };
    } catch {
      return failure("invalid");
    }
  };

  return { readResponse, readRaw, readParsed };
}

export function createSourceForgePort(options: SourceForgeOptions): SourceForgePort {
  if (!validRepository(options.repository))
    throw new Error("Source repository must be an exact owner/name value.");
  const { readResponse, readParsed, readRaw } = sourceTransport(options);
  const readRepository = async (): Promise<ForgeReadResult<ForgeRepository>> =>
    readParsed(repositoryPath(options.repository), (value) =>
      parseRepository(value, options.repository),
    );

  const readCommit = async (
    repository: string,
    sha: string,
  ): Promise<ForgeReadResult<ForgeCommit>> => {
    if (!validRepository(repository) || !isFullGitObjectId(sha)) return failure("invalid");
    return readParsed(`${repositoryPath(repository)}/commits/${sha}`, (value) =>
      parseCommit(value, repository, sha),
    );
  };

  const appendEntries = async (
    commits: Map<string, ForgeCommit>,
    commitRepository: string,
    entries: readonly SourceCommitFields[],
  ): Promise<ForgeReadResult<null>> => {
    for (const fields of entries) {
      let commitResult: ForgeReadResult<ForgeCommit>;
      if (fields.tree === null) {
        commitResult = await readCommit(commitRepository, fields.sha);
      } else {
        commitResult = { ok: true, value: commitFromFields(commitRepository, fields) };
      }
      if (!commitResult.ok) return failure(commitResult.reason);
      const commit = commitResult.value;
      if (!matchesCommitFields(commit, fields)) return failure("invalid");
      const existing = commits.get(commit.sha);
      if (existing !== undefined && !sameCommit(existing, commit)) return failure("invalid");
      commits.set(commit.sha, commit);
    }
    if (commits.size > maximumRecords) return failure("invalid");
    return { ok: true, value: null };
  };

  const readCommitList = async (
    repository: string,
    number: number,
    head: string,
    commitRepository = repository,
  ): Promise<ForgeReadResult<CommitListResult>> => {
    if (
      !validRepository(repository) ||
      !validRepository(commitRepository) ||
      !isFullGitObjectId(head) ||
      !Number.isSafeInteger(number) ||
      number <= 0
    )
      return failure("invalid");
    return collectCommits(repository, number, head, commitRepository);
  };

  const collectCommits = async (
    repository: string,
    number: number,
    head: string,
    commitRepository: string,
  ): Promise<ForgeReadResult<CommitListResult>> => {
    let path = `${repositoryPath(repository)}/pulls/${String(number)}/commits`;
    const seenCursors = new Set<string>();
    const commits = new Map<string, ForgeCommit>();
    let identity: CommitListPage | undefined;
    for (let page = 0; page < maximumPages; page++) {
      const result = await readParsed(path, (value) =>
        parseCommitListPage(value, commitRepository, head),
      );
      if (!result.ok) return failure(result.reason);
      const current = result.value;
      identity ??= current;
      if (!sameCommitPage(identity, current)) return failure("invalid");
      const appended = await appendEntries(commits, commitRepository, current.entries);
      if (!appended.ok) return failure(appended.reason);

      if (current.next === null) return finishCommitList(commits, head, current.mergeBaseSha);
      if (seenCursors.has(current.next)) return failure("invalid");
      seenCursors.add(current.next);
      path = `${repositoryPath(repository)}/pulls/${String(number)}/commits?cursor=${encodeURIComponent(current.next)}`;
    }
    return failure("invalid");
  };

  const readPullRequestCommits = async (
    repository: string,
    number: number,
    head: string,
  ): Promise<ForgeReadResult<readonly ForgeCommit[]>> => {
    const result = await readCommitList(repository, number, head);
    if (!result.ok) return failure(result.reason);
    return { ok: true, value: result.value.commits };
  };

  const readSummary = async (
    repository: string,
    item: unknown,
  ): Promise<ForgeReadResult<ForgePullRequestSummary>> => {
    try {
      const listItem = record(item, "pullRequestPage.item");
      const number = positiveInteger(listItem.number, "pullRequestPage.item.number");
      const detail = await readParsed(
        `${repositoryPath(repository)}/pulls/${String(number)}`,
        parsePullMetadata,
      );
      if (!detail.ok) return failure(detail.reason);
      if (detail.value.number !== number || !matchesImmutableListItem(listItem, detail.value))
        return failure("invalid");
      return { ok: true, value: summaryFromMetadata(detail.value, repository) };
    } catch {
      return failure("invalid");
    }
  };

  // Source list rows omit the merge SHA. Resolve bounded groups under the same
  // monotonic deadline, then validate in list order regardless of response order.
  const readSummaries = async (
    repository: string,
    items: readonly unknown[],
  ): Promise<ForgeReadResult<ForgePullRequestSummary[]>> => {
    const summaries = new Map<number, ForgePullRequestSummary>();
    const width = 4;
    for (let start = 0; start < items.length; start += width) {
      const batch = items.slice(start, start + width);
      const results = await Promise.all(batch.map((item) => readSummary(repository, item)));
      for (const result of results) {
        if (!result.ok) return failure(result.reason);
        const summary = result.value;
        const existing = summaries.get(summary.number);
        if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(summary))
          return failure("invalid");
        summaries.set(summary.number, summary);
      }
    }
    return { ok: true, value: [...summaries.values()] };
  };

  const readPage = async (
    query: { readonly repository: string; readonly cursor?: string | undefined },
    suffix: string,
  ): Promise<ForgeReadResult<unknown>> => {
    if (!validRepository(query.repository)) return failure("invalid");
    const path = repositoryPath(query.repository) + "/" + suffix;
    if (query.cursor === undefined) return readRaw(path);
    try {
      cursor(query.cursor, "page.cursor");
      return readRaw(path + "&cursor=" + encodeURIComponent(query.cursor));
    } catch {
      return failure("invalid");
    }
  };

  const readPullRequestPage = async (query: {
    readonly repository: string;
    readonly state: ForgePullState;
    readonly cursor?: string | undefined;
  }): Promise<ForgeReadResult<ForgePage<ForgePullRequestSummary>>> => {
    const result = await readPage(query, `pulls?state=${query.state}`);
    if (!result.ok) return failure(result.reason);
    try {
      const data = record(result.value, "pullRequestPage");
      if (!Array.isArray(data.items) || data.items.length > maximumRecords)
        throw new SourceRecordError("pullRequestPage.items must be a bounded array");
      const next = cursor(data.next, "pullRequestPage.next");
      const summaries = await readSummaries(query.repository, data.items);
      if (!summaries.ok) return failure(summaries.reason);
      return { ok: true, value: { items: summaries.value, next } };
    } catch {
      return failure("invalid");
    }
  };

  const readPullRequest = async (
    repository: string,
    number: number,
  ): Promise<ForgeReadResult<ForgePullRequest>> => {
    if (!validRepository(repository) || !Number.isSafeInteger(number) || number <= 0)
      return failure("invalid");
    const metadataResult = await readParsed(
      `${repositoryPath(repository)}/pulls/${String(number)}`,
      parsePullMetadata,
    );
    if (!metadataResult.ok) return failure(metadataResult.reason);
    const metadata = metadataResult.value;
    if (metadata.number !== number) return failure("invalid");
    const summary = summaryFromMetadata(metadata, repository);
    const headResult = await readCommit(metadata.headRepo, metadata.headSha);
    if (!headResult.ok) return failure(headResult.reason);
    const headCommit = headResult.value;
    const head = { ...summary.head, tree: headCommit.tree };

    if (metadata.state !== "merged") {
      return {
        ok: true,
        value: {
          ...summary,
          head,
          title: metadata.title,
          body: metadata.body,
          mergeBase: null,
          landing: null,
          originalCommits: [],
        },
      };
    }
    return readMergedPull(repository, metadata, summary, headCommit);
  };

  const readMergedPull = async (
    repository: string,
    metadata: SourcePullMetadata,
    summary: ForgePullRequestSummary,
    headCommit: ForgeCommit,
  ): Promise<ForgeReadResult<ForgePullRequest>> => {
    const number = metadata.number;
    const head = { ...summary.head, tree: headCommit.tree };
    if (metadata.mergeCommitSha === null) return failure("invalid");

    const landingResult = await readCommit(repository, metadata.mergeCommitSha);
    if (!landingResult.ok) return failure(landingResult.reason);
    const landingCommit = landingResult.value;
    const commitsResult = await readCommitList(
      repository,
      number,
      metadata.headSha,
      metadata.headRepo,
    );
    if (!commitsResult.ok) return failure(commitsResult.reason);
    if (
      landingCommit.sha === headCommit.sha ||
      commitsResult.value.commits.some((commit) => commit.sha === landingCommit.sha)
    )
      return failure("invalid");
    const listedHead = commitsResult.value.commits.find(
      (commit) => commit.sha === metadata.headSha,
    );
    if (listedHead === undefined || !sameCommit(listedHead, headCommit)) return failure("invalid");
    if (landingCommit.tree !== headCommit.tree) return failure("invalid");

    return {
      ok: true,
      value: {
        ...summary,
        head,
        title: metadata.title,
        body: metadata.body,
        mergeBase: {
          repository,
          kind: "branch",
          name: metadata.base,
          sha: commitsResult.value.mergeBaseSha,
          tree: null,
        },
        landing: {
          sha: landingCommit.sha,
          tree: landingCommit.tree,
          parents: landingCommit.parents,
        },
        originalCommits: commitsResult.value.commits,
      },
    };
  };

  const readReleasePage = async (query: {
    readonly repository: string;
    readonly cursor?: string | undefined;
  }): Promise<ForgeReadResult<ForgePage<ForgeRelease>>> => {
    const result = await readPage(query, "releases?limit=100");
    if (!result.ok) return failure(result.reason);
    try {
      return parseReleases(result.value);
    } catch {
      return failure("invalid");
    }
  };

  return {
    kind: "source",
    supported: true,
    capabilities: readOnlyCapabilities,
    readRepository,
    readBranchRules: () => readRaw(`${repositoryPath(options.repository)}/ci/rules`),
    readTagRules: () => readRaw(`${repositoryPath(options.repository)}/tag-rules`),
    readReleases: async () => {
      const result = await readRaw(`${repositoryPath(options.repository)}/releases?limit=100`);
      if (!result.ok) return result;
      if (isRecord(result.value) && Array.isArray(result.value.releases))
        return { ok: true, value: result.value.releases };
      return result;
    },
    readPullRequestPage,
    readPullRequest,
    readPullRequestCommits,
    readCommit,
    readReleasePage,
    checkWrite(write: ForgeWriteRequest): ForgeOperationDecision {
      return decideForgeWrite(readOnlyCapabilities, write);
    },
    async commitExists(
      repository: string,
      sha: string,
    ): Promise<ForgeReadResult<"exists" | "missing">> {
      if (!isFullGitObjectId(sha) || !validRepository(repository)) return failure("unavailable");
      const result = await readResponse(`${repositoryPath(repository)}/commits/${sha}`);
      if (!result.ok) return failure(result.reason);
      const response = result.value;
      if (response.status === 404) {
        await cancelBody(response);
        return { ok: true, value: "missing" };
      }
      if (response.status !== 200) {
        await cancelBody(response);
        return failure("unavailable");
      }
      if (await confirmsCommit(response, sha)) return { ok: true, value: "exists" };
      return failure("unavailable");
    },
    async commitTree(repository: string, sha: string): Promise<ForgeReadResult<string>> {
      if (!isFullGitObjectId(sha) || !validRepository(repository)) return failure("unavailable");
      const result = await readRaw(`${repositoryPath(repository)}/commits/${sha}`);
      if (!result.ok) return failure(result.reason);
      if (isRecord(result.value) && isFullGitObjectId(result.value.tree))
        return { ok: true, value: result.value.tree };
      return failure("unavailable");
    },
  };
}
