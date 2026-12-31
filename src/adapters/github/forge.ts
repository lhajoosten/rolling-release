import type { ReleaseGitTag } from "../../ports/release-plan.ts";
import { decideForgeWrite } from "../../domain/forge/write-policy.ts";
import { isFullGitObjectId } from "../../domain/git/object-id.ts";
import type { GitObjectFormat } from "../../domain/git/object-id.ts";
import type {
  ForgeCapabilities,
  ForgeCommit,
  ForgeOperationDecision,
  ForgePage,
  ForgePullRequest,
  ForgePullRequestSummary,
  ForgeRelease,
  ForgeRepository,
  ForgeWriteRequest,
} from "../../domain/forge/model.ts";
import type {
  ForgePullRequestPageQuery,
  ForgeReadFailureReason,
  ForgeReadResult,
  ForgeReleasePageQuery,
  GithubForgePort,
} from "../../ports/forge.ts";
import { forgeReader, sameCommit } from "../forge-reader.ts";
import {
  cursor,
  parseGithubCommit,
  parseGithubPullMetadata,
  parseGithubReleaseFields,
  parseGithubRepository,
  GithubRecordError,
  type GithubPullMetadata,
} from "./records.ts";

const defaultBaseUrl = "https://api.github.com/";
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const maximumPages = 100;
const maximumRecords = 10_000;
const pageSize = 100;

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

export interface GithubForgeOptions {
  readonly repository: string;
  readonly token?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly objectFormat?: GitObjectFormat;
  readonly fetch?: typeof fetch;
  readonly pause?: (milliseconds: number) => Promise<unknown>;
  readonly budgetMs?: number;
  readonly timeoutMs?: number;
  readonly jitter?: boolean;
  readonly random?: () => number;
  readonly now?: () => number;
}

interface RawRead {
  readonly value: unknown;
  readonly headers: Headers;
}

function validRepository(repository: string): boolean {
  return repositoryPattern.test(repository) && !/[\r\n]/u.test(repository);
}

function allowedProtocol(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

function normalizeBaseUrl(value: string): string {
  const url = URL.parse(value);
  if (
    !url ||
    !allowedProtocol(url) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["/", "/api/v3", "/api/v3/"].includes(url.pathname)
  )
    throw new Error(
      "GitHub base URL must be an HTTPS API root (loopback HTTP is allowed for local fixtures).",
    );
  const pathname = url.pathname === "/api/v3" ? "/api/v3/" : url.pathname;
  return `${url.origin}${pathname}`;
}

function failure<T>(reason: ForgeReadFailureReason): ForgeReadResult<T> {
  return { ok: false, reason };
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel();
}

async function readJson(
  response: Response,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false }> {
  try {
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false };
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function branch(repository: string, name: string, sha: string) {
  return { repository, kind: "branch", name, sha, tree: null } as const;
}

function summaryFromMetadata(metadata: GithubPullMetadata): ForgePullRequestSummary {
  const landingSha = metadata.state === "merged" ? metadata.mergeCommitSha : null;
  return {
    number: metadata.number,
    ...(landingSha !== null ? { landingSha } : {}),
    state: metadata.state,
    draft: metadata.draft,
    author: metadata.author,
    base: branch(metadata.baseRepository, metadata.base, metadata.baseSha),
    head: branch(metadata.headRepository, metadata.head, metadata.headSha),
  };
}

function pageCursor(value: unknown, path: string): string {
  const result = cursor(value, path);
  if (result === null || !/^[1-9]\d*$/u.test(result) || !Number.isSafeInteger(Number(result)))
    throw new GithubRecordError(`${path} must be a positive page cursor`);
  return result;
}

function nextCursor(target: URL, expected: URL): string {
  const next = pageCursor(target.searchParams.get("page"), "githubPage.next");
  if (
    target.searchParams.getAll("page").length !== 1 ||
    Number(next) !== Number(expected.searchParams.get("page")) + 1
  )
    throw new GithubRecordError("GitHub pagination skips or repeats a page");
  for (const [key, value] of target.searchParams)
    if (key !== "page" && value !== expected.searchParams.get(key))
      throw new GithubRecordError("GitHub pagination changes filters");
  return next;
}

function sameEndpoint(target: URL, expected: URL) {
  return (
    target.origin === expected.origin &&
    target.pathname === expected.pathname &&
    !target.username &&
    !target.password
  );
}

function nextPage(link: string | null, expected: URL): string | null {
  if (link === null) return null;
  const expression = /<([^>]+)>\s*;\s*rel="?next"?/gu;
  const matches = [...link.matchAll(expression)];
  if (matches.length === 0) {
    if (/rel="?next"?/u.test(link))
      throw new GithubRecordError("GitHub pagination contains an invalid next link");
    return null;
  }
  if (matches.length !== 1)
    throw new GithubRecordError("GitHub pagination has multiple next links");
  const target = URL.parse(matches[0]?.[1] ?? "");
  if (!target || !sameEndpoint(target, expected))
    throw new GithubRecordError("GitHub next link changes the API endpoint");
  return nextCursor(target, expected);
}

interface CommitListResult {
  readonly mergeBaseSha: string;
  readonly commits: readonly ForgeCommit[];
}

function validPull(repository: string, number: number): boolean {
  return validRepository(repository) && Number.isSafeInteger(number) && number > 0;
}

function initialPage(raw: string | undefined, path: string) {
  if (raw === undefined) return "1";
  try {
    return pageCursor(raw, path);
  } catch {
    return null;
  }
}

function indexCommits(index: Map<string, ForgeCommit>, items: readonly ForgeCommit[]) {
  for (const item of items) {
    const prior = index.get(item.sha);
    if (prior && !sameCommit(item, prior)) return false;
    index.set(item.sha, item);
  }
  return index.size <= maximumRecords;
}

function connected(index: ReadonlyMap<string, ForgeCommit>, head: string, base: string) {
  const visited = new Set<string>();
  const pending = [head];
  let reached = false;
  while (pending.length) {
    const next = pending.pop();
    if (next === undefined || visited.has(next)) continue;
    if (next === base) {
      reached = true;
      continue;
    }
    const current = index.get(next);
    if (!current) return false;
    visited.add(next);
    pending.push(...current.parents);
  }
  return reached && visited.size === index.size;
}

function commitGraph(
  index: ReadonlyMap<string, ForgeCommit>,
  head: string,
  count: number | undefined,
): ForgeReadResult<CommitListResult> {
  if (!index.has(head) || (count !== undefined && index.size !== count)) return failure("invalid");
  const commits = [...index.values()];
  const external = new Set(
    commits.flatMap((c) => c.parents).filter((parent) => !index.has(parent)),
  );
  const [mergeBaseSha] = external;
  if (!mergeBaseSha || external.size !== 1 || !connected(index, head, mergeBaseSha))
    return failure("invalid");
  return { ok: true, value: { mergeBaseSha, commits } };
}

function addUnique<K, V>(map: Map<K, V>, key: K, value: V) {
  const prior = map.get(key);
  if (prior !== undefined && !sameJson(prior, value))
    throw new GithubRecordError("Conflicting page identity");
  map.set(key, value);
}

function pullSummaries(items: readonly unknown[], state: ForgePullRequestPageQuery["state"]) {
  const summaries = new Map<number, ForgePullRequestSummary>();
  for (const item of items) {
    const metadata = parseGithubPullMetadata(item);
    if (
      (state === "open" && metadata.state !== "open") ||
      (state === "closed" && metadata.state === "open")
    )
      throw new GithubRecordError("Inconsistent pull state");
    if (state === "merged" && metadata.state !== "merged") continue;
    addUnique(summaries, metadata.number, summaryFromMetadata(metadata));
  }
  return [...summaries.values()];
}

function isTagEntry(item: unknown): item is { ref: string; object?: unknown } {
  return (
    !!item &&
    typeof item === "object" &&
    "ref" in item &&
    typeof item.ref === "string" &&
    item.ref.startsWith("refs/tags/v")
  );
}

function matchesTag(target: unknown, tag: ReleaseGitTag) {
  return (
    !!target &&
    typeof target === "object" &&
    "sha" in target &&
    target.sha === tag.objectSha &&
    "type" in target &&
    target.type === (tag.peeled ? "tag" : "commit")
  );
}

function compareTagRefs(
  entries: readonly unknown[],
  tags: readonly ReleaseGitTag[],
): ForgeReadResult<boolean> {
  const pending = new Map(
    tags
      .filter((t) => /^v[0-9]+\.[0-9]+\.[0-9]+$/u.test(t.name))
      .map((t) => ["refs/tags/" + t.name, t]),
  );
  for (const item of entries) {
    if (!isTagEntry(item)) return failure("invalid");
    if (!/^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+$/u.test(item.ref)) continue;
    const tag = pending.get(item.ref);
    if (!tag || !matchesTag(item.object, tag)) return { ok: true, value: false };
    pending.delete(item.ref);
  }
  return { ok: true, value: pending.size === 0 };
}

function parseTagRef(value: unknown, ref: string | null, sha?: string) {
  if (!value || typeof value !== "object" || !("object" in value))
    throw new GithubRecordError("Missing tag");
  if (
    ref === null ? !("sha" in value) || value.sha !== sha : !("ref" in value) || value.ref !== ref
  )
    throw new GithubRecordError("Wrong tag");
  return tagTarget(value.object);
}
function tagTarget(target: unknown) {
  if (
    !target ||
    typeof target !== "object" ||
    !("sha" in target) ||
    !("type" in target) ||
    !isFullGitObjectId(target.sha) ||
    (target.type !== "tag" && target.type !== "commit")
  )
    throw new GithubRecordError("Invalid target");
  return { sha: target.sha, type: target.type };
}
function releaseRecords(items: readonly unknown[]) {
  const byId = new Map<string, ForgeRelease>(),
    byTag = new Map<string, ForgeRelease>();
  for (const item of items) {
    const { id, tag, name, body, target, draft, prerelease } = parseGithubReleaseFields(item);
    const release = { id, tag, name, body, targetOid: target, draft, prerelease };
    addUnique(byId, id, release);
    addUnique(byTag, tag, release);
  }
  return [...byId.values()];
}

function indexReleases(
  items: readonly ForgeRelease[],
  releases: Map<string, ForgeRelease>,
  tags: Map<string, ForgeRelease>,
) {
  try {
    for (const release of items) {
      addUnique(releases, release.id, release);
      addUnique(tags, release.tag, release);
    }
  } catch {
    return false;
  }
  return true;
}

async function allReleases(
  repository: string,
  read: GithubForgePort["readReleasePage"],
): ReturnType<GithubForgePort["readReleases"]> {
  const releases = new Map<string, ForgeRelease>();
  const tags = new Map<string, ForgeRelease>();
  let page: string | undefined;
  for (let i = 0; i < maximumPages; i++) {
    const result = await read({ repository, ...(page === undefined ? {} : { cursor: page }) });
    if (!result.ok) return result;
    if (!indexReleases(result.value.items, releases, tags)) return failure("invalid");
    if (releases.size > maximumRecords) return failure("invalid");
    if (result.value.next === null)
      return {
        ok: true,
        value: [...releases.values()].map(({ tag, targetOid, draft, prerelease }) => ({
          tag,
          targetOid,
          draft,
          prerelease,
        })),
      };
    page = result.value.next;
  }
  return failure("invalid");
}

function requestedPull(metadata: GithubPullMetadata, repository: string, number: number) {
  return metadata.number === number && metadata.baseRepository === repository;
}

function canReadMerged(
  metadata: GithubPullMetadata,
): metadata is GithubPullMetadata & { mergeCommitSha: string; commitCount: number } {
  return (
    metadata.mergeCommitSha !== null &&
    metadata.commitCount !== null &&
    metadata.commitCount > 0 &&
    !(metadata.allowedMergeMethods.length === 1 && metadata.allowedMergeMethods.includes("rebase"))
  );
}
// A single landing must collapse the entire original graph onto the exact base.
// A one-commit rebase is indistinguishable from a one-commit squash here.
function verifiedMethod(metadata: GithubPullMetadata, landing: ForgeCommit) {
  const { parents } = landing;
  const methods = metadata.allowedMergeMethods;
  if (parents.length === 2 && parents[1] === metadata.headSha)
    return methods.length === 0 || methods.includes("merge");
  return (
    parents.length === 1 &&
    parents[0] === metadata.baseSha &&
    (methods.length === 0 || methods.includes("squash"))
  );
}

function mergedPull(
  metadata: GithubPullMetadata,
  head: ForgeCommit,
  landing: ForgeCommit,
  graph: CommitListResult,
): ForgeReadResult<ForgePullRequest> {
  const listed = graph.commits.find((commit) => commit.sha === metadata.headSha);
  if (
    !listed ||
    !sameCommit(head, listed) ||
    head.tree !== landing.tree ||
    head.sha === landing.sha ||
    graph.commits.some((commit) => commit.sha === landing.sha)
  )
    return failure("invalid");
  const summary = summaryFromMetadata(metadata);
  const { sha, tree, parents } = landing;
  return {
    ok: true,
    value: {
      ...summary,
      head: { ...summary.head, tree: head.tree },
      title: metadata.title,
      body: metadata.body,
      mergeBase: branch(metadata.baseRepository, metadata.base, graph.mergeBaseSha),
      landing: { sha, tree, parents },
      originalCommits: graph.commits,
    },
  };
}

async function parseResponse(response: Response): Promise<ForgeReadResult<RawRead>> {
  if (response.status !== 200) {
    await cancelBody(response);
    return failure("unavailable");
  }
  const json = await readJson(response);
  return json.ok
    ? { ok: true, value: { value: json.value, headers: response.headers } }
    : failure("unavailable");
}

async function inspectCommit(
  response: Response,
  repository: string,
  sha: string,
): Promise<ForgeReadResult<"exists" | "missing">> {
  if (response.status === 404) {
    await cancelBody(response);
    return { ok: true, value: "missing" };
  }
  const raw = await parseResponse(response);
  if (!raw.ok) return raw;
  try {
    parseGithubCommit(raw.value.value, repository, sha);
    return { ok: true, value: "exists" };
  } catch {
    return failure("unavailable");
  }
}

function githubReader(options: GithubForgeOptions, base: string) {
  const readResponse = forgeReader(options, base, "GitHub", {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "rolling-release",
    ...(options.token ? { authorization: "Bearer " + options.token } : {}),
  });
  const readRaw = async (path: string): Promise<ForgeReadResult<RawRead>> => {
    const result = await readResponse(path);
    if (!result.ok) return result;
    return parseResponse(result.value);
  };

  const readParsed = async <T>(
    path: string,
    parser: (value: unknown) => T,
  ): Promise<ForgeReadResult<T>> => {
    const raw = await readRaw(path);
    if (!raw.ok) return raw;
    try {
      return { ok: true, value: parser(raw.value.value) };
    } catch {
      return failure("invalid");
    }
  };

  return { readResponse, readRaw, readParsed };
}
export function createGithubForgePort(options: GithubForgeOptions): GithubForgePort {
  if (!validRepository(options.repository))
    throw new Error("GitHub repository must be an exact owner/name value.");
  const base = normalizeBaseUrl(options.baseUrl ?? defaultBaseUrl);
  const objectFormat = options.objectFormat ?? "sha1";
  if (objectFormat !== "sha1" && objectFormat !== "sha256")
    throw new Error("GitHub object format must be explicitly selected");
  const { readResponse, readRaw, readParsed } = githubReader(options, base);
  const commitPath = (repository: string, sha: string) =>
    repositoryPath(repository) + "/commits/" + sha;
  const repositoryPath = (repository: string): string => {
    if (!validRepository(repository)) throw new Error("GitHub repository is invalid");
    return `repos/${repository}`;
  };

  const readRepository = async (): Promise<ForgeReadResult<ForgeRepository>> =>
    readParsed(repositoryPath(options.repository), (value) =>
      parseGithubRepository(value, options.repository, objectFormat),
    );

  const readCommit: GithubForgePort["readCommit"] = async (repository, sha) => {
    if (!validRepository(repository) || !isFullGitObjectId(sha)) return failure("invalid");
    return readParsed(commitPath(repository, sha), (value) =>
      parseGithubCommit(value, repository, sha),
    );
  };

  const readPage = async <T>(
    path: string,
    parse: (items: readonly unknown[]) => readonly T[],
  ): Promise<ForgeReadResult<ForgePage<T>>> => {
    const raw = await readRaw(path);
    if (!raw.ok) return raw;
    try {
      const { value, headers } = raw.value;
      if (!Array.isArray(value) || value.length > pageSize) return failure("invalid");
      const next = nextPage(headers.get("link"), new URL(base + path));
      return { ok: true, value: { items: parse(value), next } };
    } catch {
      return failure("invalid");
    }
  };

  const readCommitList = async (
    repository: string,
    number: number,
    head: string,
    commitRepository = repository,
    expectedCount?: number,
  ): Promise<ForgeReadResult<CommitListResult>> => {
    if (
      !validPull(repository, number) ||
      !validRepository(commitRepository) ||
      !isFullGitObjectId(head)
    )
      return failure("invalid");
    const commits = new Map<string, ForgeCommit>();
    const seen = new Set<string>();
    let page = "1";
    for (let i = 0; i < maximumPages; i++) {
      const path =
        repositoryPath(repository) +
        "/pulls/" +
        String(number) +
        "/commits?per_page=" +
        String(pageSize) +
        "&page=" +
        page;
      const result = await readPage(path, (items) =>
        items.map((item) => parseGithubCommit(item, commitRepository)),
      );
      if (!result.ok) return result;
      if (!indexCommits(commits, result.value.items)) return failure("invalid");
      const next = result.value.next;
      if (next === null) return commitGraph(commits, head, expectedCount);
      if (seen.has(next)) return failure("invalid");
      seen.add(next);
      page = next;
    }
    return failure("invalid");
  };
  const readPullRequestCommits: GithubForgePort["readPullRequestCommits"] = async (
    repository,
    number,
    head,
  ) => {
    const result = await readCommitList(repository, number, head);
    if (!result.ok) return failure(result.reason);
    return { ok: true, value: result.value.commits };
  };

  const readPullRequestPage = async (
    query: ForgePullRequestPageQuery,
  ): Promise<ForgeReadResult<ForgePage<ForgePullRequestSummary>>> => {
    const page = initialPage(query.cursor, "pullRequestPage.cursor");
    if (!validRepository(query.repository) || !page) return failure("invalid");
    const state = query.state === "open" ? "open" : "closed";
    const path =
      repositoryPath(query.repository) +
      "/pulls?state=" +
      state +
      "&per_page=" +
      String(pageSize) +
      "&page=" +
      page;
    return readPage(path, (items) => pullSummaries(items, query.state));
  };
  const readPullRequest = async (
    repository: string,
    number: number,
  ): Promise<ForgeReadResult<ForgePullRequest>> => {
    if (!validPull(repository, number)) return failure("invalid");
    const metadataResult = await readParsed(
      `${repositoryPath(repository)}/pulls/${String(number)}`,
      parseGithubPullMetadata,
    );
    if (!metadataResult.ok) return failure(metadataResult.reason);
    const metadata = metadataResult.value;
    if (!requestedPull(metadata, repository, number)) return failure("invalid");
    const summary = summaryFromMetadata(metadata);

    if (metadata.state !== "merged")
      return {
        ok: true,
        value: {
          ...summary,
          title: metadata.title,
          body: metadata.body,
          mergeBase: null,
          landing: null,
          originalCommits: [],
        },
      };
    if (!canReadMerged(metadata)) return failure("invalid");
    const headResult = await readCommit(metadata.headRepository, metadata.headSha);
    if (!headResult.ok) return failure(headResult.reason);
    const headCommit = headResult.value;
    const landingResult = await readCommit(repository, metadata.mergeCommitSha);
    if (!landingResult.ok) return failure(landingResult.reason);
    const landingCommit = landingResult.value;
    if (!verifiedMethod(metadata, landingCommit)) return failure("invalid");
    const commitsResult = await readCommitList(
      repository,
      number,
      metadata.headSha,
      metadata.headRepository,
      metadata.commitCount,
    );
    if (!commitsResult.ok) return failure(commitsResult.reason);
    return mergedPull(metadata, headCommit, landingCommit, commitsResult.value);
  };
  async function resolveRelease(
    repository: string,
    release: ForgeRelease,
  ): Promise<ForgeReadResult<ForgeRelease>> {
    if (isFullGitObjectId(release.targetOid)) return { ok: true, value: release };
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(release.tag)) return failure("invalid");
    const prefix = repositoryPath(repository) + "/git/";
    const ref = await readParsed(prefix + "ref/tags/" + release.tag, (value) =>
      parseTagRef(value, "refs/tags/" + release.tag),
    );
    if (!ref.ok) return ref;
    let target = ref.value;
    if (target.type === "tag") {
      const peeled = await readParsed(prefix + "tags/" + target.sha, (value) =>
        parseTagRef(value, null, target.sha),
      );
      if (!peeled.ok) return peeled;
      target = peeled.value;
    }
    if (target.type !== "commit") return failure("invalid");
    return { ok: true, value: { ...release, targetOid: target.sha } };
  }

  const readReleasePage = async (
    query: ForgeReleasePageQuery,
  ): Promise<ForgeReadResult<ForgePage<ForgeRelease>>> => {
    const page = initialPage(query.cursor, "releasePage.cursor");
    if (!validRepository(query.repository) || !page) return failure("invalid");
    const batch = await readPage(
      repositoryPath(query.repository) + "/releases?per_page=" + String(pageSize) + "&page=" + page,
      releaseRecords,
    );
    if (!batch.ok) return batch;
    const items: ForgeRelease[] = [];
    for (const release of batch.value.items) {
      const resolved = await resolveRelease(query.repository, release);
      if (!resolved.ok) return resolved;
      items.push(resolved.value);
    }
    return { ok: true, value: { items, next: batch.value.next } };
  };
  return {
    kind: "github",
    supported: true,
    capabilities: readOnlyCapabilities,
    readRepository,
    verifySnapshot: async (head, tags) => {
      const branchRef = await readParsed(
        repositoryPath(options.repository) + "/git/ref/heads/main",
        (value) => parseTagRef(value, "refs/heads/main"),
      );
      if (!branchRef.ok) return branchRef;
      if (branchRef.value.type !== "commit" || branchRef.value.sha !== head)
        return { ok: true, value: false };
      const prefix = repositoryPath(options.repository) + "/git/matching-refs/tags/v";
      const refs = await readRaw(prefix);
      if (!refs.ok) return refs;
      const entries = refs.value.value;
      if (!Array.isArray(entries) || refs.value.headers.has("link")) return failure("invalid");
      return compareTagRefs(entries, tags);
    },
    readPullRequestPage,
    readPullRequest,
    readPullRequestCommits,
    readCommit,
    readReleasePage,
    checkWrite(write: ForgeWriteRequest): ForgeOperationDecision {
      return decideForgeWrite(readOnlyCapabilities, write);
    },
    readBranchRules: async () => failure("unsupported"),
    readTagRules: async () => failure("unsupported"),
    readReleases: () => allReleases(options.repository, readReleasePage),
    async commitExists(
      repository: string,
      sha: string,
    ): Promise<ForgeReadResult<"exists" | "missing">> {
      if (!validRepository(repository) || !isFullGitObjectId(sha)) return failure("invalid");
      const result = await readResponse(commitPath(repository, sha));
      if (!result.ok) return result;
      return inspectCommit(result.value, repository, sha);
    },
    async commitTree(repository: string, sha: string): Promise<ForgeReadResult<string>> {
      const result = await readCommit(repository, sha);
      if (!result.ok) return failure(result.reason);
      return { ok: true, value: result.value.tree };
    },
  };
}
