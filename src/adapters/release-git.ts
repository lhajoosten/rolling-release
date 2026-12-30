import { gitObjectFormat, isFullGitObjectId } from "../domain/git/object-id.ts";
import {
  ReleaseGitReadError,
  type ReleaseGitCommit,
  type ReleaseGitSnapshot,
  type ReleasePlanGitPort,
} from "../ports/release-plan.ts";
import { runGit } from "./git.ts";
import { parseObjectFormat, parseTagRecords, repositoryFromRemote } from "./release-git-records.ts";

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
  if (!shallow.ok || !["true", "false"].includes(shallow.stdout.trim()))
    throw new ReleaseGitReadError("Cannot determine Git history depth");
  if (shallow.stdout.trim() === "true")
    return {
      ok: false,
      reason: "shallow-history",
      objectFormat: null,
      branch: null,
      headSha: null,
      tags: [],
    };

  const formatResult = await runGit(root, ["rev-parse", "--show-object-format"]);
  const format = parseObjectFormat(formatResult.stdout.trim());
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
      "--format=%(refname)%00%(objectname)%00%(*objectname)",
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
  const tags = parseTagRecords(tagResult.stdout, format);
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

async function readOriginRepository(root: string): Promise<string | null> {
  const result = await runGit(root, ["remote", "get-url", "origin"]);
  if (!result.ok) return null;
  return repositoryFromRemote(result.stdout);
}

async function isAncestor(root: string, ancestor: string, descendant: string): Promise<boolean> {
  if (!isFullGitObjectId(ancestor) || !isFullGitObjectId(descendant)) return false;
  const result = await runGit(root, ["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.ok) return true;
  if (result.exitCode === 1) return false;
  throw new ReleaseGitReadError("Cannot determine Git ancestry");
}

async function readRevisionRange(
  root: string,
  from: string,
  to: string,
  firstParent: boolean,
): Promise<readonly string[] | null> {
  if (!isFullGitObjectId(from) || !isFullGitObjectId(to)) return null;
  const result = await runGit(root, [
    "log",
    ...(firstParent ? ["--first-parent"] : []),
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
    "--format=%H%x00%T%x00%P%x00%an%x00%ae%x00%s",
    `${sha}^{commit}`,
  ]);
  if (!result.ok) return null;
  const output = result.stdout.endsWith("\n") ? result.stdout.slice(0, -1) : result.stdout;
  const parts = output.split("\0");
  const commitSha = parts[0];
  const tree = parts[1];
  const parentsText = parts[2];
  const authorName = parts[3];
  const authorEmail = parts[4];
  const subject = parts[5];
  if (
    parts.length !== 6 ||
    commitSha === undefined ||
    tree === undefined ||
    parentsText === undefined ||
    authorName === undefined ||
    authorEmail === undefined ||
    subject === undefined ||
    commitSha !== sha ||
    !isFullGitObjectId(tree)
  )
    return null;
  const parents = parentsText === "" ? [] : parentsText.split(" ");
  if (parents.some((parent) => !isFullGitObjectId(parent))) return null;
  return { sha: commitSha, tree, parents, subject, authorName, authorEmail };
}

function safeTrackedPath(path: string): boolean {
  if (!/^[A-Za-z0-9._/-]+$/u.test(path) || path.startsWith("/") || path.endsWith("/")) return false;
  return !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

async function readTrackedFile(
  root: string,
  revision: string,
  path: string,
): Promise<string | null> {
  if (!isFullGitObjectId(revision) || !safeTrackedPath(path)) return null;
  const entry = await runGit(root, [
    "ls-tree",
    "--full-tree",
    "--format=%(objectmode)",
    revision,
    "--",
    path,
  ]);
  if (!entry.ok) throw new ReleaseGitReadError("Cannot inspect tracked path");
  if (entry.stdout === "") return null;
  if (!["100644", "100755"].includes(entry.stdout.trim()))
    throw new ReleaseGitReadError("Tracked path is not a regular file");
  const result = await runGit(root, ["show", `${revision}:${path}`], { requireUtf8: true });
  if (!result.ok) throw new ReleaseGitReadError("Cannot read tracked file");
  return result.stdout;
}

export function createReleaseGitPort(root: string): ReleasePlanGitPort {
  return {
    readSnapshot: () => readSnapshot(root),
    readOriginRepository: () => readOriginRepository(root),
    isAncestor: (ancestor, descendant) => isAncestor(root, ancestor, descendant),
    readFirstParentRange: (from, to) => readRevisionRange(root, from, to, true),
    readCommitRange: (from, to) => readRevisionRange(root, from, to, false),
    readCommit: (sha) => readCommit(root, sha),
    readTrackedFile: (revision, path) => readTrackedFile(root, revision, path),
  };
}
