import {
  gitObjectFormat,
  isFullGitObjectId,
  type GitObjectFormat,
} from "../domain/git/object-id.ts";
import type {
  ReleaseGitCommit,
  ReleaseGitSnapshot,
  ReleaseGitTag,
  ReleasePlanGitPort,
} from "../ports/release-plan.ts";
import { runGit } from "./git.ts";

function objectFormat(value: string): GitObjectFormat | null {
  return value === "sha1" || value === "sha256" ? value : null;
}

function parseTags(stdout: string, format: GitObjectFormat): ReleaseGitTag[] | null {
  const tags: ReleaseGitTag[] = [];
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const [name, objectSha, peeled] = line.split("\0");
    if (!name || !objectSha || !isFullGitObjectId(objectSha)) return null;
    const target = peeled && peeled.length > 0 ? peeled : objectSha;
    if (
      !isFullGitObjectId(target) ||
      gitObjectFormat(objectSha) !== format ||
      gitObjectFormat(target) !== format
    )
      return null;
    tags.push({ name, objectSha, commitSha: target, peeled: Boolean(peeled) });
  }
  return tags;
}

async function readSnapshot(root: string): Promise<ReleaseGitSnapshot> {
  const inside = await runGit(root, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true")
    return {
      ok: false,
      reason: "not-repository",
      objectFormat: null,
      branch: null,
      headSha: null,
      tags: [],
    };
  const shallow = await runGit(root, ["rev-parse", "--is-shallow-repository"]);
  if (shallow.ok && shallow.stdout.trim() === "true")
    return {
      ok: false,
      reason: "shallow-history",
      objectFormat: null,
      branch: null,
      headSha: null,
      tags: [],
    };

  const formatResult = await runGit(root, ["rev-parse", "--show-object-format"]);
  const format = objectFormat(formatResult.stdout.trim());
  if (!formatResult.ok || format === null)
    return {
      ok: false,
      reason: "format-unknown",
      objectFormat: null,
      branch: null,
      headSha: null,
      tags: [],
    };

  const [branchResult, headResult, tagResult] = await Promise.all([
    runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
    runGit(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
    runGit(root, [
      "for-each-ref",
      "--format=%(refname:short)%00%(objectname)%00%(*objectname)",
      "refs/tags",
    ]),
  ]);
  const branch = branchResult.ok ? branchResult.stdout.trim() : "";
  const headSha = headResult.ok ? headResult.stdout.trim() : "";
  if (headSha !== "" && (!isFullGitObjectId(headSha) || gitObjectFormat(headSha) !== format))
    return {
      ok: false,
      reason: "format-unknown",
      objectFormat: null,
      branch: null,
      headSha: null,
      tags: [],
    };
  if (!tagResult.ok)
    return {
      ok: false,
      reason: "tag-read-failed",
      objectFormat: null,
      branch: null,
      headSha: null,
      tags: [],
    };
  const tags = parseTags(tagResult.stdout, format);
  if (tags === null)
    return {
      ok: false,
      reason: "tag-read-failed",
      objectFormat: null,
      branch: null,
      headSha: null,
      tags: [],
    };

  return {
    ok: true,
    reason: null,
    objectFormat: format,
    branch: branch === "" ? null : branch,
    headSha: headSha === "" ? null : headSha,
    tags,
  };
}

async function isAncestor(root: string, ancestor: string, descendant: string): Promise<boolean> {
  if (!isFullGitObjectId(ancestor) || !isFullGitObjectId(descendant)) return false;
  const result = await runGit(root, ["merge-base", "--is-ancestor", ancestor, descendant]);
  return result.ok;
}

async function readFirstParentRange(
  root: string,
  from: string,
  to: string,
): Promise<readonly string[] | null> {
  if (!isFullGitObjectId(from) || !isFullGitObjectId(to)) return null;
  const result = await runGit(root, [
    "log",
    "--first-parent",
    "--reverse",
    "--format=%H",
    "--no-show-signature",
    `${from}..${to}`,
    "--",
  ]);
  if (!result.ok) return null;
  const lines = result.stdout.split("\n").filter((line) => line.length > 0);
  if (lines.some((line) => !isFullGitObjectId(line))) return null;
  return lines;
}

async function readCommit(root: string, sha: string): Promise<ReleaseGitCommit | null> {
  if (!isFullGitObjectId(sha)) return null;
  const result = await runGit(root, [
    "show",
    "-s",
    "--format=%H%x00%T%x00%P%x00%s",
    `${sha}^{commit}`,
  ]);
  if (!result.ok) return null;
  const parts = result.stdout.split("\0");
  const commitSha = parts[0];
  const tree = parts[1];
  const parentsText = parts[2];
  const subject = parts[3];
  if (
    parts.length !== 4 ||
    commitSha === undefined ||
    tree === undefined ||
    parentsText === undefined ||
    subject === undefined ||
    commitSha !== sha ||
    !isFullGitObjectId(tree)
  )
    return null;
  const parents = parentsText === "" ? [] : parentsText.split(" ");
  if (parents.some((parent) => !isFullGitObjectId(parent))) return null;
  return { sha: commitSha, tree, parents, subject };
}

export function createReleaseGitPort(root: string): ReleasePlanGitPort {
  return {
    readSnapshot: () => readSnapshot(root),
    isAncestor: (ancestor, descendant) => isAncestor(root, ancestor, descendant),
    readFirstParentRange: (from, to) => readFirstParentRange(root, from, to),
    readCommit: (sha) => readCommit(root, sha),
  };
}
