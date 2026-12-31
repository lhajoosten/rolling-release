import { isFullGitObjectId } from "./object-id.ts";

export interface ParsedGitCommitObject {
  readonly tree: string;
  readonly parents: readonly string[];
  readonly authorName: string;
  readonly authorEmail: string;
  readonly subject: string;
}

interface GitIdentity {
  readonly kind: "author" | "committer";
  readonly name: string;
  readonly email: string;
}

function parseGitIdentity(line: string): GitIdentity | null {
  let kind: GitIdentity["kind"];
  if (line.startsWith("author ")) kind = "author";
  else if (line.startsWith("committer ")) kind = "committer";
  else return null;
  const body = line.slice(kind.length + 1);
  const open = body.lastIndexOf(" <");
  if (open < 1) return null;
  const name = body.slice(0, open);
  const afterOpen = body.slice(open + 2);
  const close = afterOpen.lastIndexOf("> ");
  if (close < 0) return null;
  const email = afterOpen.slice(0, close);
  const stamp = afterOpen.slice(close + 2);
  if (name.length === 0 || email.length === 0 || !/^\d+ [+-]\d{4}$/u.test(stamp)) return null;
  return { kind, name, email };
}

export function parseGitCommitObject(value: string): ParsedGitCommitObject | null {
  const separator = value.indexOf("\n\n");
  if (separator < 0) return null;
  const headers = value.slice(0, separator).split("\n");
  const message = value.slice(separator + 2);
  const messageEnd = message.indexOf("\n");
  const subject = messageEnd === -1 ? message : message.slice(0, messageEnd);
  if (headers.length < 3 || subject.length === 0 || /[\r\n]/u.test(subject)) return null;

  const first = headers[0] ?? "";
  if (!first.startsWith("tree ") || !isFullGitObjectId(first.slice(5))) return null;
  const tree = first.slice(5);
  const fields = parseHeaders(headers.slice(1));
  if (!fields) return null;
  const { parents, author } = fields;
  return {
    tree,
    parents,
    authorName: author.name,
    authorEmail: author.email,
    subject,
  };
}

function parseHeaders(headers: readonly string[]) {
  const parents: string[] = [];
  const identities: Partial<Record<GitIdentity["kind"], GitIdentity>> = {};
  for (const line of headers) {
    if (line.startsWith("parent ")) {
      const parent = line.slice(7);
      if (!isFullGitObjectId(parent) || parents.includes(parent)) return null;
      parents.push(parent);
      continue;
    }
    const identity = parseGitIdentity(line);
    if (identity === null || identities[identity.kind] !== undefined) return null;
    identities[identity.kind] = identity;
  }
  if (!identities.author || !identities.committer) return null;
  return { parents, author: identities.author };
}
