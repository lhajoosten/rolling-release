import { forgeCursor } from "../../domain/forge/cursor.ts";
import { isFullGitObjectId } from "../../domain/git/object-id.ts";
import type { GitObjectFormat } from "../../domain/git/object-id.ts";
import type { ForgeCommit, ForgePullState, ForgeRepository } from "../../domain/forge/model.ts";

export class GithubRecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubRecordError";
  }
}

function invalid(message: string): never {
  throw new GithubRecordError(message);
}

export function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    invalid(`${path} must be an object`);
  return Object.fromEntries(Object.entries(value));
}

export function text(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value)
    invalid(`${path} must be a non-empty exact string`);
  return value;
}

export function bodyText(value: unknown, path: string): string {
  if (typeof value !== "string") invalid(`${path} must be a string`);
  return value;
}

export function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") invalid(`${path} must be a boolean`);
  return value;
}

export function positiveInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    invalid(`${path} must be a positive integer`);
  return value;
}

export function nonNegativeInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    invalid(`${path} must be a non-negative integer`);
  return value;
}

export function oid(value: unknown, path: string): string {
  if (!isFullGitObjectId(value)) invalid(`${path} must be a full Git object ID`);
  return value;
}

export function repositoryName(value: unknown, path: string): string {
  const result = text(value, path);
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(result) ||
    /[\r\n]/u.test(result)
  )
    invalid(`${path} must be an exact owner/name repository`);
  return result;
}

export function cursor(value: unknown, path: string): string | null {
  return forgeCursor(value, path);
}

function repositoryBranches(data: Record<string, unknown>, defaultBranch: string) {
  let branches: string[];
  if (data.branches === undefined) {
    branches = [];
  } else {
    if (!Array.isArray(data.branches)) invalid("repository.branches must be an array");
    branches = data.branches.map((branch, index) =>
      text(branch, `repository.branches[${String(index)}]`),
    );
  }
  if (data.branches !== undefined && !branches.includes(defaultBranch))
    invalid("repository branches do not include the default branch");

  return branches;
}

export function parseGithubRepository(
  value: unknown,
  expectedRepository: string,
  objectFormat: GitObjectFormat,
): ForgeRepository {
  const data = record(value, "repository");
  const fullName = repositoryName(data.full_name, "repository.full_name");
  if (fullName !== expectedRepository)
    throw new GithubRecordError("repository owner/name does not match the requested repository");
  const [owner, name] = fullName.split("/");
  if (owner === undefined || name === undefined) invalid("repository owner/name is incomplete");
  const id = positiveInteger(data.id, "repository.id");
  const defaultBranch = text(data.default_branch, "repository.default_branch");
  const archived = boolean(data.archived, "repository.archived");
  const privateRepository = boolean(data.private, "repository.private");
  const permissions =
    data.permissions === undefined ? {} : record(data.permissions, "repository.permissions");
  const admin = permissions.admin;
  if (admin !== undefined && typeof admin !== "boolean")
    invalid("repository.permissions.admin must be a boolean");
  const branches = repositoryBranches(data, defaultBranch);
  return {
    id: String(id),
    owner,
    name,
    visibility: privateRepository ? "private" : "public",
    objectFormat,
    defaultBranch,
    archived,
    viewerCanAdminister: admin === true,
    branches,
  };
}

export function parseGithubCommit(
  value: unknown,
  repository: string,
  expectedSha?: string,
): ForgeCommit {
  const data = record(value, "commit");
  const sha = oid(data.sha, "commit.sha");
  if (expectedSha !== undefined && sha !== expectedSha)
    throw new GithubRecordError("commit.sha does not match the requested commit");
  const commit = record(data.commit, "commit.commit");
  const tree = oid(record(commit.tree, "commit.tree").sha, "commit.tree.sha");
  if (!Array.isArray(data.parents) || Object.hasOwn(commit, "parents"))
    invalid("commit.parents must be an array");
  const parents = data.parents.map((parent, index) =>
    oid(
      record(parent, `commit.parents[${String(index)}]`).sha,
      `commit.parents[${String(index)}].sha`,
    ),
  );
  if (new Set(parents).size !== parents.length) invalid("commit.parents contains duplicates");
  const message = bodyText(commit.message, "commit.message");
  const subject = message.split("\n", 1)[0] ?? "";
  if (subject.length === 0 || subject.trim() !== subject || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(subject))
    invalid("commit subject is missing or unsafe");
  const author = record(commit.author, "commit.author");
  return {
    repository,
    sha,
    tree,
    parents,
    subject,
    authorName: text(author.name, "commit.author.name"),
    authorEmail: text(author.email, "commit.author.email"),
  };
}

const mergeMethods = new Set(["merge", "squash", "rebase"]);

export interface GithubPullMetadata {
  readonly number: number;
  readonly commitCount: number | null;
  readonly state: ForgePullState;
  readonly draft: boolean;
  readonly author: string | null;
  readonly title: string;
  readonly body: string;
  readonly base: string;
  readonly baseRepository: string;
  readonly baseSha: string;
  readonly head: string;
  readonly headRepository: string;
  readonly headSha: string;
  readonly mergeCommitSha: string | null;
  readonly allowedMergeMethods: readonly string[];
}

function hasMergeTimestamp(data: Record<string, unknown>) {
  const mergedAt = data.merged_at;
  if (
    mergedAt !== null &&
    mergedAt !== undefined &&
    (typeof mergedAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(mergedAt))
  )
    invalid("pullRequest.merged_at must be a timestamp or null");
  const hasMergedAt = mergedAt !== null && mergedAt !== undefined;

  return hasMergedAt;
}

function githubState(data: Record<string, unknown>): ForgePullState {
  const rawState = data.state;
  if (rawState !== "open" && rawState !== "closed") invalid("pullRequest.state is unsupported");
  const hasMergedAt = hasMergeTimestamp(data);
  if (rawState === "open" && hasMergedAt) invalid("open pull request has merge evidence");
  const state: ForgePullState = rawState === "closed" && hasMergedAt ? "merged" : rawState;
  if (data.merged !== undefined && data.merged !== hasMergedAt)
    invalid("pullRequest.merged contradicts merged_at");

  return state;
}

function readMergeMethods(data: Record<string, unknown>) {
  let allowedMergeMethods: string[];
  if (data.allowed_merge_methods === undefined) {
    allowedMergeMethods = [];
  } else {
    if (!Array.isArray(data.allowed_merge_methods))
      invalid("pullRequest.allowed_merge_methods must be an array");
    allowedMergeMethods = data.allowed_merge_methods.map((method, index) => {
      const methodValue = text(method, `pullRequest.allowed_merge_methods[${String(index)}]`);
      if (!mergeMethods.has(methodValue))
        invalid("pullRequest.allowed_merge_methods is unsupported");
      return methodValue;
    });
  }

  return allowedMergeMethods;
}

export function parseGithubPullMetadata(value: unknown): GithubPullMetadata {
  const data = record(value, "pullRequest");
  const number = positiveInteger(data.number, "pullRequest.number");
  const commitCount =
    data.commits === undefined ? null : nonNegativeInteger(data.commits, "pullRequest.commits");
  const state = githubState(data);
  const draft = boolean(data.draft, "pullRequest.draft");
  const user = data.user;
  const author =
    user === null || user === undefined
      ? null
      : text(record(user, "pullRequest.user").login, "pullRequest.user.login");
  const title = bodyText(data.title, "pullRequest.title");
  const body = data.body === null ? "" : bodyText(data.body, "pullRequest.body");
  const base = record(data.base, "pullRequest.base");
  const head = record(data.head, "pullRequest.head");
  const baseRepository = repositoryName(
    record(base.repo, "pullRequest.base.repo").full_name,
    "pullRequest.base.repo.full_name",
  );
  const headRepository = repositoryName(
    record(head.repo, "pullRequest.head.repo").full_name,
    "pullRequest.head.repo.full_name",
  );
  const mergeCommitSha =
    data.merge_commit_sha === null || data.merge_commit_sha === undefined
      ? null
      : oid(data.merge_commit_sha, "pullRequest.merge_commit_sha");
  const allowedMergeMethods = readMergeMethods(data);
  return {
    number,
    commitCount,
    state,
    draft,
    author,
    title,
    body,
    base: text(base.ref, "pullRequest.base.ref"),
    baseRepository,
    baseSha: oid(base.sha, "pullRequest.base.sha"),
    head: text(head.ref, "pullRequest.head.ref"),
    headRepository,
    headSha: oid(head.sha, "pullRequest.head.sha"),
    mergeCommitSha,
    allowedMergeMethods,
  };
}

export interface GithubReleaseFields {
  readonly id: string;
  readonly tag: string;
  readonly name: string;
  readonly body: string;
  readonly target: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
}

export function parseGithubReleaseFields(value: unknown): GithubReleaseFields {
  const data = record(value, "release");
  return {
    id: String(positiveInteger(data.id, "release.id")),
    tag: text(data.tag_name, "release.tag_name"),
    name: data.name === null ? "" : text(data.name, "release.name"),
    body: data.body === null ? "" : bodyText(data.body, "release.body"),
    target: text(data.target_commitish, "release.target_commitish"),
    draft: boolean(data.draft, "release.draft"),
    prerelease: boolean(data.prerelease, "release.prerelease"),
  };
}

export interface GithubRefFields {
  readonly sha: string;
  readonly type: string;
}

export function parseGithubRef(value: unknown): GithubRefFields {
  const data = record(value, "ref");
  const object = record(data.object, "ref.object");
  return { sha: oid(object.sha, "ref.object.sha"), type: text(object.type, "ref.object.type") };
}
