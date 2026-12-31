import { repositoryIdentity, branchIdentity } from "../../domain/release-plan/identity.ts";
import type {
  ForgeCommit,
  ForgePullRequest,
  ForgePullRequestSummary,
  ForgeRef,
  ForgeRepository,
} from "../../domain/forge/model.ts";
import type {
  ForgeContractPort,
  ForgeReadResult,
  ForgeReadFailureReason,
} from "../../ports/forge.ts";
import { parseUniqueJson } from "../../domain/config/unique-json.ts";
import { forgeReader, sameCommit } from "../forge-reader.ts";

interface AzureOptions {
  readonly repository: string;
  readonly projectId: string;
  readonly repositoryId: string;
  readonly token?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
}
class ReadError extends Error {
  readonly reason: ForgeReadFailureReason;
  constructor(reason: ForgeReadFailureReason = "invalid") {
    super(reason);
    this.reason = reason;
  }
}
function requireValue(ok: unknown): asserts ok {
  if (!ok) throw new ReadError();
}
function object(value: unknown): Record<string, unknown> {
  requireValue(value !== null && typeof value === "object" && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}
function text(value: unknown) {
  requireValue(
    typeof value === "string" && value !== "" && value.trim() === value && !/[\p{Cc}]/u.test(value),
  );
  return value;
}
function oid(value: unknown) {
  const id = text(value);
  requireValue(/^[0-9a-f]{40}$/u.test(id) && !/^0+$/u.test(id));
  return id;
}
function uuid(value: unknown) {
  const id = text(value);
  requireValue(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(id));
  return id;
}
async function read<T>(action: () => Promise<T>): Promise<ForgeReadResult<T>> {
  try {
    return { ok: true, value: await action() };
  } catch (error) {
    return { ok: false, reason: error instanceof ReadError ? error.reason : "invalid" };
  }
}
function list(value: unknown): readonly unknown[] {
  const page = object(value);
  requireValue(Array.isArray(page.value) && page.count === page.value.length);
  return page.value;
}
function branch(repository: string, name: unknown, commit: unknown): ForgeRef {
  const ref = text(name);
  requireValue(ref.startsWith("refs/heads/") && branchIdentity(ref.slice(11)));
  return {
    kind: "branch",
    name: ref.slice(11),
    sha: oid(object(commit).commitId),
    tree: null,
    repository,
  };
}
function summary(data: Record<string, unknown>, options: AzureOptions): ForgePullRequestSummary {
  const { repository } = options;
  const number = data.pullRequestId;
  requireValue(typeof number === "number" && Number.isSafeInteger(number) && number > 0);
  requireValue(
    object(data.repository).id === options.repositoryId &&
      data.status === "completed" &&
      data.mergeStatus === "succeeded" &&
      data.isDraft === false,
  );
  const head = branch(repository, data.sourceRefName, data.lastMergeSourceCommit);
  const base = branch(repository, data.targetRefName, data.lastMergeTargetCommit);
  return {
    number,
    head,
    base,
    author: uuid(object(data.createdBy).id),
    draft: false,
    state: "merged",
    landingSha: oid(object(data.lastMergeCommit).commitId),
  };
}
function parseCommit(repository: string, sha: string, value: unknown): ForgeCommit {
  const data = object(value);
  requireValue(
    data.commitId === sha &&
      Array.isArray(data.parents) &&
      typeof data.comment === "string" &&
      data.commentTruncated !== true,
  );
  const parents = data.parents.map(oid);
  requireValue(new Set(parents).size === parents.length);
  const author = object(data.author);
  return {
    repository,
    sha,
    parents,
    tree: oid(data.treeId),
    subject: text(data.comment.split("\n")[0]),
    authorName: text(author.name),
    authorEmail: text(author.email),
  };
}
function azureReader(options: AzureOptions) {
  const { projectId, repositoryId } = options;
  const [owner] = options.repository.split("/");
  const base =
    "https://dev.azure.com/" +
    owner +
    "/" +
    uuid(projectId) +
    "/_apis/git/repositories/" +
    uuid(repositoryId);
  const request = forgeReader(options, base, "Azure Repos", {
    accept: "application/json",
    ...(options.token ? { authorization: "Bearer " + options.token } : {}),
  });
  const get = async (path: string) => {
    const response = await request(path + (path.includes("?") ? "&" : "?") + "api-version=7.1");
    if (!response.ok) throw new ReadError(response.reason);
    const r = response.value;
    requireValue(
      r.status === 200 &&
        !r.headers.has("x-ms-continuationtoken") &&
        !r.headers.has("content-range"),
    );
    return parseUniqueJson(await r.text());
  };
  return { base, get };
}

export function createAzureForgePort(options: AzureOptions): ForgeContractPort {
  const { repository, projectId, repositoryId } = options;
  requireValue(repositoryIdentity(repository, "ado"));
  const [owner, project, name] = repository.split("/");
  requireValue(owner && project && name);
  const { base, get } = azureReader(options);
  function scoped(repo: string) {
    requireValue(repo === repository);
  }
  const metadata = async (): Promise<ForgeRepository> => {
    const data = object(await get("")),
      info = object(data.project);
    requireValue(
      data.id === repositoryId &&
        data.name === name &&
        info.id === projectId &&
        info.name === project &&
        info.state === "wellFormed" &&
        data.isDisabled === false &&
        data.defaultBranch === "refs/heads/main" &&
        data.url === base,
    );
    return {
      name,
      owner,
      id: repositoryId,
      visibility: text(info.visibility),
      objectFormat: "sha1",
      defaultBranch: "main",
      archived: false,
      viewerCanAdminister: false,
      branches: ["main"],
    };
  };
  const commit = async (sha: string) =>
    parseCommit(repository, sha, await get("/commits/" + oid(sha)));
  function pullPath(number: number) {
    requireValue(Number.isSafeInteger(number) && number > 0);
    return "/pullrequests/" + String(number);
  }
  const originals = async (number: number, head: string) => {
    const records = list(await get(pullPath(number) + "/commits?$top=100"));
    requireValue(records.length > 0 && records.length < 100);
    const commits: ForgeCommit[] = [];
    for (const item of records) {
      const record = object(item),
        original = await commit(oid(record.commitId));
      requireValue(
        !commits.some((c) => c.sha === original.sha) &&
          typeof record.comment === "string" &&
          record.comment.split("\n")[0] === original.subject,
      );
      commits.push(original);
    }
    requireValue(commits.some((c) => c.sha === head));
    return commits;
  };
  const pull = async (number: number): Promise<ForgePullRequest> => {
    const data = object(await get(pullPath(number))),
      ref = summary(data, options);
    requireValue(ref.number === number && ref.landingSha && !data.forkSource);
    const landing = await commit(ref.landingSha);
    const head = await commit(ref.head.sha);
    const method = object(data.completionOptions).mergeStrategy;
    requireValue(
      landing.parents[0] === ref.base.sha &&
        head.tree === landing.tree &&
        ((method === "squash" && landing.parents.length === 1) ||
          (method === "noFastForward" &&
            landing.parents.length === 2 &&
            landing.parents[1] === head.sha)),
    );
    const originalCommits = await originals(number, head.sha);
    requireValue(originalCommits.some((c) => sameCommit(c, head)));
    return {
      ...ref,
      head: { ...ref.head, tree: head.tree },
      landing,
      mergeBase: ref.base,
      title: "",
      body: "",
      originalCommits,
    };
  };
  return {
    kind: "ado",
    supported: true,
    capabilities: {
      readRepository: true,
      readPullRequests: true,
      readCommits: true,
      readReleases: false,
      createDraft: false,
      publishRelease: false,
      editPullRequest: false,
      closePullRequest: false,
      namespaceOperations: false,
    },
    readRepository: () => read(metadata),
    readCommit: (repo, sha) =>
      read(() => {
        scoped(repo);
        return commit(sha);
      }),
    readPullRequest: (repo, number) =>
      read(() => {
        scoped(repo);
        return pull(number);
      }),
    readPullRequestCommits: (repo, number, head) =>
      read(() => {
        scoped(repo);
        return originals(number, head);
      }),
    readPullRequestPage: (q) =>
      read(async () => {
        scoped(q.repository);
        requireValue(q.state === "closed" || q.state === "merged");
        const offset = Number(q.cursor ?? "0");
        requireValue(
          Number.isSafeInteger(offset) &&
            offset >= 0 &&
            offset <= 10000 &&
            String(offset) === (q.cursor ?? "0"),
        );
        const rows = list(
          await get(
            "/pullrequests?searchCriteria.status=completed&$top=100&$skip=" + String(offset),
          ),
        );
        requireValue(rows.length <= 100);
        return {
          items: rows.map((row) => summary(object(row), options)),
          next: rows.length === 100 ? String(offset + 100) : null,
        };
      }),
    readReleasePage: async () => ({ ok: false, reason: "unsupported" }),
    verifySnapshot: (head, tags) =>
      read(async () => {
        const main = list(await get("/refs?filter=heads/main"))
          .map(object)
          .filter((r) => r.name === "refs/heads/main");
        requireValue(main.length === 1 && main[0]?.objectId === head);
        const raw = list(await get("/refs?filter=tags/&peelTags=true"));
        const seen = new Set<string>();
        requireValue(raw.length === tags.length);
        for (const item of raw) {
          const entry = object(item),
            ref = text(entry.name);
          const expected = tags.find((t) => "refs/tags/" + t.name === ref);
          requireValue(
            expected &&
              !seen.has(ref) &&
              oid(entry.objectId) === expected.objectSha &&
              oid(entry.peeledObjectId ?? entry.objectId) === expected.commitSha,
          );
          seen.add(ref);
        }
        return true;
      }),
    checkWrite: () => ({ allowed: false, reason: "unsupported" }),
  };
}
