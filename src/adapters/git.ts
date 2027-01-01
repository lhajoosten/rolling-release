import { isUtf8 } from "node:buffer";
import { execFile } from "node:child_process";
import { isFullGitObjectId } from "../domain/git/object-id.ts";
import type { GitPort, GitSnapshot, GitTag } from "../ports/doctor.ts";

export interface CommandResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
}

export function gitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  for (const variable of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_SHALLOW_FILE",
  ])
    delete environment[variable];
  return environment;
}

export function runGit(
  root: string,
  args: readonly string[],
  options: { requireUtf8?: boolean } = {},
): Promise<CommandResult> {
  return new Promise((resolveResult) => {
    execFile(
      "git",
      ["--no-pager", "--no-optional-locks", "--no-replace-objects", ...args],
      {
        cwd: root,
        encoding: "buffer",
        timeout: 10_000,
        maxBuffer: 16 * 1024 * 1024,
        env: gitEnvironment(),
      },
      (error, stdout) => {
        const exitCode =
          error === null ? 0 : typeof error.code === "number" && !error.killed ? error.code : null;
        resolveResult({
          ok: error === null && (!options.requireUtf8 || isUtf8(stdout)),
          exitCode,
          stdout: stdout.toString("utf8"),
        });
      },
    );
  });
}

async function readHead(root: string): Promise<string | null> {
  const result = await runGit(root, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const value = result.stdout.trim();
  return result.ok && isFullGitObjectId(value) ? value : null;
}

async function readCurrentBranch(root: string): Promise<string | null> {
  const result = await runGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const value = result.stdout.trim();
  return result.ok && value.length > 0 ? value : null;
}

function parseTag(record: string): GitTag | null {
  const [name, objectName, peeled] = record.split("\0");
  if (!name) return null;
  const commitSha = peeled && peeled.length > 0 ? peeled : objectName;
  if (!isFullGitObjectId(commitSha)) return null;
  return { name, commitSha };
}

async function readTags(root: string): Promise<GitTag[] | null> {
  const result = await runGit(root, [
    "for-each-ref",
    "--format=%(refname:short)%00%(objectname)%00%(*objectname)",
    "refs/tags",
  ]);
  if (!result.ok) return null;
  const tags: GitTag[] = [];
  for (const line of result.stdout.split("\n")) {
    if (!line) continue;
    const tag = parseTag(line);
    if (tag !== null) tags.push(tag);
  }
  return tags;
}

async function readSnapshot(root: string): Promise<GitSnapshot> {
  const inside = await runGit(root, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return {
      ok: false,
      reason: "not-repository",
      currentBranch: null,
      headSha: null,
      tags: [],
    };
  }
  const shallow = await runGit(root, ["rev-parse", "--is-shallow-repository"]);
  if (shallow.ok && shallow.stdout.trim() === "true") {
    return {
      ok: false,
      reason: "shallow-history",
      currentBranch: null,
      headSha: null,
      tags: [],
    };
  }
  const [currentBranch, headSha, tags] = await Promise.all([
    readCurrentBranch(root),
    readHead(root),
    readTags(root),
  ]);
  if (tags === null) {
    return {
      ok: false,
      reason: "tag-read-failed",
      currentBranch: null,
      headSha: null,
      tags: [],
    };
  }
  return { ok: true, reason: null, currentBranch, headSha, tags };
}

function validBranchName(branch: string): boolean {
  return (
    branch.length > 0 &&
    branch.length <= 256 &&
    !branch.startsWith("-") &&
    /^[A-Za-z0-9._/-]+$/u.test(branch)
  );
}

async function branchCommit(root: string, branch: string): Promise<string | null> {
  if (!validBranchName(branch)) return null;
  const result = await runGit(root, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  const value = result.stdout.trim();
  return result.ok && isFullGitObjectId(value) ? value : null;
}

async function isAncestor(root: string, ancestor: string, descendant: string): Promise<boolean> {
  if (!isFullGitObjectId(ancestor) || !isFullGitObjectId(descendant)) return false;
  const result = await runGit(root, ["merge-base", "--is-ancestor", ancestor, descendant]);
  return result.ok;
}

async function commitExists(root: string, sha: string): Promise<boolean> {
  if (!isFullGitObjectId(sha)) return false;
  const result = await runGit(root, ["cat-file", "-e", `${sha}^{commit}`]);
  return result.ok;
}

export function createGitPort(root: string): GitPort {
  return {
    readSnapshot: () => readSnapshot(root),
    branchCommit: (branch) => branchCommit(root, branch),
    isAncestor: (ancestor, descendant) => isAncestor(root, ancestor, descendant),
    commitExists: (sha) => commitExists(root, sha),
  };
}
