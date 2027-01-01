import { forgeCursor } from "../../domain/forge/cursor.ts";
import { isFullGitObjectId } from "../../domain/git/object-id.ts";
import type {
  ForgeCommit,
  ForgePullState,
  ForgeRelease,
  ForgeRepository,
} from "../../domain/forge/model.ts";

export class SourceRecordError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceRecordError";
  }
}

function invalid(message: string): never {
  throw new SourceRecordError(message);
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

export function pullState(value: unknown, path: string): ForgePullState {
  if (value === "open" || value === "closed" || value === "merged") return value;
  return invalid(`${path} has an unsupported pull state`);
}

export function cursor(value: unknown, path: string): string | null {
  return forgeCursor(value, path);
}

export function parseRepository(value: unknown, expectedRepository?: string): ForgeRepository {
  const data = record(value, "repository");
  const objectFormat = data.objectFormat;
  if (objectFormat !== "sha1" && objectFormat !== "sha256")
    invalid("repository.objectFormat must be sha1 or sha256");
  if (!Array.isArray(data.branches)) invalid("repository.branches must be an array");
  const owner = text(data.owner, "repository.owner");
  const name = text(data.name, "repository.name");
  if (expectedRepository !== undefined && `${owner}/${name}` !== expectedRepository)
    throw new SourceRecordError("repository owner/name does not match the requested repository");
  return {
    id: text(data.id, "repository.id"),
    owner,
    name,
    visibility: text(data.visibility, "repository.visibility"),
    objectFormat,
    defaultBranch: text(data.defaultBranch, "repository.defaultBranch"),
    archived: boolean(data.archived, "repository.archived"),
    viewerCanAdminister: boolean(data.viewerCanAdminister, "repository.viewerCanAdminister"),
    branches: data.branches.map((branch, index) =>
      text(branch, `repository.branches[${String(index)}]`),
    ),
  };
}

export interface SourceCommitFields {
  readonly sha: string;
  readonly tree: string | null;
  readonly parents: readonly string[];
  readonly subject: string;
  readonly authorName: string;
  readonly authorEmail: string;
}

function commitSubject(data: Record<string, unknown>): string {
  if (typeof data.title === "string") return text(data.title, "commit.title");
  if (typeof data.message === "string") {
    const subject = data.message.split("\n", 1)[0] ?? "";
    return text(subject, "commit.message subject");
  }
  return invalid("commit subject is missing");
}

export function parseCommitFields(value: unknown, repository: string): SourceCommitFields {
  const data = record(value, "commit");
  const sha = oid(data.sha, "commit.sha");
  if (
    data.repository !== undefined &&
    repositoryName(data.repository, "commit.repository") !== repository
  )
    invalid("commit.repository does not match the requested repository");
  const tree = data.tree === undefined || data.tree === null ? null : oid(data.tree, "commit.tree");
  if (!Array.isArray(data.parents)) invalid("commit.parents must be an array");
  const parents = data.parents.map((parent, index) =>
    oid(parent, `commit.parents[${String(index)}]`),
  );
  if (new Set(parents).size !== parents.length) invalid("commit.parents contains duplicates");
  const author = record(data.author, "commit.author");
  return {
    sha,
    tree,
    parents,
    subject: commitSubject(data),
    authorName: text(author.name, "commit.author.name"),
    authorEmail: text(author.email, "commit.author.email"),
  };
}

export function parseCommit(value: unknown, repository: string, expectedSha?: string): ForgeCommit {
  const fields = parseCommitFields(value, repository);
  if (fields.tree === null) throw new SourceRecordError("commit.tree is missing");
  if (expectedSha !== undefined && fields.sha !== expectedSha)
    throw new SourceRecordError("commit.sha does not match the requested commit");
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

export interface SourcePullMetadata {
  readonly number: number;
  readonly state: ForgePullState;
  readonly draft: boolean;
  readonly author: string | null;
  readonly title: string;
  readonly body: string;
  readonly base: string;
  readonly baseSha: string;
  readonly head: string;
  readonly headRepo: string;
  readonly headSha: string;
  readonly mergeCommitSha: string | null;
}

export function parsePullMetadata(value: unknown): SourcePullMetadata {
  const data = record(value, "pullRequest");
  const author = data.author === null ? null : text(data.author, "pullRequest.author");
  const mergeCommitSha =
    data.mergeCommitSha === null || data.mergeCommitSha === undefined
      ? null
      : oid(data.mergeCommitSha, "pullRequest.mergeCommitSha");
  return {
    number: positiveInteger(data.number, "pullRequest.number"),
    state: pullState(data.state, "pullRequest.state"),
    draft: boolean(data.draft, "pullRequest.draft"),
    author,
    title: text(data.title, "pullRequest.title"),
    body: bodyText(data.body, "pullRequest.body"),
    base: text(data.base, "pullRequest.base"),
    baseSha: oid(data.baseSha, "pullRequest.baseSha"),
    head: text(data.head, "pullRequest.head"),
    headRepo: repositoryName(data.headRepo, "pullRequest.headRepo"),
    headSha: oid(data.headSha, "pullRequest.headSha"),
    mergeCommitSha,
  };
}

export function parseRelease(value: unknown): ForgeRelease {
  const data = record(value, "release");
  const name = text(data.name, "release.name");
  const tag = data.tag === undefined ? name : text(data.tag, "release.tag");
  if (tag !== name) throw new SourceRecordError("release.tag and release.name disagree");
  return {
    id: text(data.id, "release.id"),
    tag,
    name,
    body: bodyText(data.body, "release.body"),
    targetOid: oid(data.targetOid, "release.targetOid"),
    draft: boolean(data.draft, "release.draft"),
    prerelease: boolean(data.prerelease, "release.prerelease"),
  };
}
