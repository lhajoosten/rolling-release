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
  const parents: string[] = [];
  let author: { readonly name: string; readonly email: string } | null = null;
  let committer: { readonly name: string; readonly email: string } | null = null;

  for (const line of headers.slice(1)) {
    if (line.startsWith("parent ")) {
      const parent = line.slice(7);
      if (!isFullGitObjectId(parent) || parents.includes(parent)) return null;
      parents.push(parent);
      continue;
    }
    const identity = parseGitIdentity(line);
    if (identity === null) return null;
    if (identity.kind === "author") {
      if (author !== null) return null;
      author = { name: identity.name, email: identity.email };
    } else {
      if (committer !== null) return null;
      committer = { name: identity.name, email: identity.email };
    }
  }
  if (author === null || committer === null) return null;
  return {
    tree,
    parents,
    authorName: author.name,
    authorEmail: author.email,
    subject,
  };
}
