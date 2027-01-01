import { azureRead } from "./read.ts";
import { parseUniqueJson } from "../../domain/config/unique-json.ts";
import type { ForgeCommit } from "../../domain/forge/model.ts";
import type { ReleasePublicationGitPort } from "../../ports/publication.ts";

export interface AzurePublicationGitOptions {
  readonly organization: string;
  readonly projectId: string;
  readonly repositoryId: string;
  readonly repository: string;
  readonly accessToken?: string;
  readonly fetch?: typeof fetch;
}
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}
function isOid(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{40}$/u.test(value) && !/^0+$/u.test(value);
}
function valid(o: AzurePublicationGitOptions) {
  return (
    /^[a-z0-9][a-z0-9-]*$/u.test(o.organization) &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(o.projectId) &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(o.repositoryId) &&
    o.repository.split("/").length === 3
  );
}
export function createAzurePublicationGitPort(
  o: AzurePublicationGitOptions,
): ReleasePublicationGitPort {
  if (!valid(o)) throw new Error("Invalid Azure publication Git scope");
  const fetcher = o.fetch ?? fetch,
    token = o.accessToken ?? "",
    base = `https://dev.azure.com/${o.organization}/${o.projectId}/_apis/git/repositories/${o.repositoryId}`;
  async function get(sha: string) {
    if (!token || !isOid(sha)) return null;
    const r = await fetcher(base + "/commits/" + sha + "?api-version=7.1", azureRead(token));
    if (r.status !== 200) return null;
    return object(parseUniqueJson(await r.text()));
  }
  function parseCommit(c: Record<string, unknown> | null, sha: string): ForgeCommit | null {
    if (
      !c ||
      c.commitId !== sha ||
      !Array.isArray(c.parents) ||
      typeof c.comment !== "string" ||
      c.commentTruncated === true ||
      !isOid(c.treeId)
    )
      return null;
    const parents = c.parents;
    const validParents = uniqueParents(parents);
    if (!validParents) return null;
    const a = parseAuthor(c.author);
    if (!a) return null;
    const subject = c.comment.split("\n")[0];
    if (!subject) return null;
    return {
      repository: o.repository,
      sha,
      parents: validParents,
      tree: c.treeId,
      subject,
      authorName: a.name,
      authorEmail: a.email,
    };
  }
  async function readCommit(sha: string): Promise<ForgeCommit | null> {
    try {
      const c = await get(sha);
      return parseCommit(c, sha);
    } catch {
      return null;
    }
  }
  async function isAncestor(ancestor: string, descendant: string) {
    if (!isOid(ancestor) || !isOid(descendant)) return false;
    const pending = [descendant],
      seen = new Set<string>();
    while (pending.length && seen.size < 8192) {
      const sha = pending.pop()!;
      if (sha === ancestor) return true;
      if (seen.has(sha)) continue;
      seen.add(sha);
      const commit = await readCommit(sha);
      if (!commit) return false;
      pending.push(...commit.parents.filter((parent) => !seen.has(parent)));
    }
    return false;
  }
  return { readCommit, isAncestor };
}

function uniqueParents(parents: unknown[]) {
  const validParents = parents.filter((x): x is string => isOid(x));
  if (validParents.length !== parents.length || new Set(validParents).size !== validParents.length)
    return null;
  return validParents;
}

function parseAuthor(value: unknown) {
  const a = object(value);
  if (typeof a?.name !== "string" || typeof a.email !== "string") return null;
  return { name: a.name, email: a.email };
}
