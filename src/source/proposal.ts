import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyGeneratedTree } from "../controller/cycle.ts";
import { git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { gitEnvironment } from "../git.ts";
import { planFromSource } from "./lifecycle.ts";
import type { SourceReader } from "./remote.ts";

export async function createPilotProposal(
  root: string,
  remote: SourceReader,
  producer: string,
  numbers: readonly number[],
  readRefs: () => Promise<ReadonlyMap<string, string>>,
) {
  const source = sha((await readRefs()).get("refs/heads/main"));
  if ((await git(root, "rev-parse", "HEAD")).trim() !== source)
    throw new Error("Source main differs from the proposal checkout");
  const plan = await planFromSource(root, remote, producer, source, numbers);
  if (plan.kind !== "release") return plan;
  const gitDir = (
    await git(root, "rev-parse", "--path-format=absolute", "--git-common-dir")
  ).trim();
  const lock = resolve(gitDir, "rolling-release-source-proposal.lock");
  await mkdir(lock).catch(() => {
    throw new Error("Cannot acquire the Source pilot proposal writer lock");
  });
  try {
    const title = "chore(release): prepare v" + plan.review.version;
    const { head, pack } = await preparePilotCommit(root, source, title, plan.files, true);
    const proposal = await remote.pilotProposal(
      { source, head, title, notes: plan.review.markdown, pack },
      readRefs,
    );
    return { ...proposal, version: plan.review.version, source };
  } finally {
    await rmdir(lock);
  }
}

export async function preparePilotCommit(
  root: string,
  source: string,
  title: string,
  files: ReadonlyMap<string, string | Uint8Array>,
  includePack = false,
) {
  const directory = await mkdtemp(join(tmpdir(), "source-proposal-"));
  try {
    const env = gitEnvironment();
    delete env.ROLLING_RELEASE_SOURCE_APP_SECRET;
    const timestamp = (await git(root, "show", "-s", "--format=%ct", source)).trim();
    Object.assign(env, {
      GIT_INDEX_FILE: join(directory, "index"),
      GIT_AUTHOR_NAME: "rolling-release[app]",
      GIT_AUTHOR_EMAIL: "rolling-release@users.noreply.invalid",
      GIT_COMMITTER_NAME: "rolling-release[app]",
      GIT_COMMITTER_EMAIL: "rolling-release@users.noreply.invalid",
      GIT_AUTHOR_DATE: timestamp + " +0000",
      GIT_COMMITTER_DATE: timestamp + " +0000",
    });
    const run = (args: string[], input?: Buffer | string) => {
      const result = spawnSync(
        "git",
        ["--no-replace-objects", "-C", root, "-c", "commit.gpgsign=false", ...args],
        {
          env,
          input,
          timeout: 30_000,
          maxBuffer: 2 * 1024 * 1024,
        },
      );
      if (result.status !== 0)
        throw new Error("Cannot prepare Source proposal Git objects: " + args[0]);
      return result.stdout;
    };
    run(["read-tree", source]);
    for (const [path, bytes] of files) {
      const oid = sha(run(["hash-object", "-w", "--stdin"], Buffer.from(bytes)).toString().trim());
      run(["update-index", "--add", "--cacheinfo", "100644", oid, path]);
    }
    const tree = sha(run(["write-tree"]).toString().trim());
    const head = sha(run(["commit-tree", tree, "-p", source, "-m", title]).toString().trim());
    await verifyGeneratedTree(root, source, head, files);
    const pack = includePack
      ? Uint8Array.from(run(["pack-objects", "--stdout", "--revs"], head + "\n^" + source + "\n"))
          .buffer
      : new ArrayBuffer(0);
    return { head, pack };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
