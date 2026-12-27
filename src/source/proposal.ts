import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyGeneratedTree } from "../controller/cycle.ts";
import { git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { gitEnvironment } from "../git.ts";
import { planFromSource, sourceCheckoutOrigin } from "./lifecycle.ts";
import { sourceNumber, sourceObject, type SourceReader } from "./remote.ts";
import type { requireSourceJob } from "./job-context.ts";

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
  author = "rolling-release[app]",
) {
  const directory = await mkdtemp(join(tmpdir(), "source-proposal-"));
  try {
    const env = gitEnvironment();
    const timestamp = (await git(root, "show", "-s", "--format=%ct", source)).trim();
    Object.assign(env, {
      GIT_INDEX_FILE: join(directory, "index"),
      GIT_AUTHOR_NAME: author,
      GIT_AUTHOR_EMAIL: "rolling-release@users.noreply.invalid",
      GIT_COMMITTER_NAME: author,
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

const proposalRef = "refs/heads/release/next";

export async function pushNewSourceProposal(root: string, head: string) {
  const directory = await mkdtemp(join(tmpdir(), "source-push-"));
  try {
    // Refuse an advertised existing branch, even if a normal push could
    // fast-forward it. Git's receive-pack compares the advertised old OID
    // again when the update is applied, protecting the absence check.
    await writeFile(
      join(directory, "pre-push"),
      [
        "#!/bin/sh",
        "read -r local_ref local_oid remote_ref old_oid || exit 1",
        'test "$remote_ref" = refs/heads/release/next || exit 1',
        'case "$old_oid" in ""|*[!0]*) exit 1 ;; esac',
        "if read -r extra; then exit 1; fi",
        "exit 0",
        "",
      ].join("\n"),
      { mode: 0o700 },
    );
    await git(
      root,
      "-c",
      "core.hooksPath=" + directory,
      "-c",
      "http.followRedirects=false",
      "push",
      "--no-follow-tags",
      "--recurse-submodules=no",
      "origin",
      sha(head) + ":" + proposalRef,
    );
  } catch {
    throw new Error("Cannot create the absent Source release/next ref");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function createNativeProposal(
  root: string,
  remote: SourceReader,
  job: Pick<ReturnType<typeof requireSourceJob>, "createDraft">,
  source: string,
  numbers: readonly number[],
  readRefs: () => Promise<ReadonlyMap<string, string>>,
  origin: string,
) {
  const plan = await planFromSource(root, remote, source, source, numbers);
  if (plan.kind !== "release") return plan;
  const title = "chore(release): prepare v" + plan.review.version;
  const notes = plan.review.markdown;
  const { head } = await preparePilotCommit(
    root,
    source,
    title,
    plan.files,
    false,
    "Rolling Release CI",
  );
  async function currentRef() {
    const refs = await readRefs();
    const current = refs.get(proposalRef);
    if (refs.get("refs/heads/main") !== source || (current && current !== head))
      throw new Error("Source main or release/next conflicts with the expected plan");
    return current;
  }
  function matchingPull(pull: Awaited<ReturnType<SourceReader["selfProposal"]>>) {
    if (
      pull.state !== "open" ||
      typeof pull.draft !== "boolean" ||
      pull.headRepo !== remote.repository ||
      pull.base !== "main" ||
      pull.head !== "release/next" ||
      pull.baseSha !== source ||
      pull.headSha !== head ||
      pull.title !== title ||
      pull.body !== notes
    )
      throw new Error("Open Source proposal differs from the exact plan");
    return { number: pull.number, draft: pull.draft };
  }
  const current = await currentRef();
  const open = await remote.openSelfProposal();
  if (open) {
    const existing = matchingPull(open);
    if (!current || !(await currentRef()))
      throw new Error("Source proposal has no matching branch");
    return { ...existing, head, version: plan.review.version, created: false };
  }
  if (!current) {
    if ((await sourceCheckoutOrigin(root, remote.repository)) !== origin)
      throw new Error("Source changed the protected checkout's Git origin");
    await pushNewSourceProposal(root, head);
  }
  if (!(await currentRef())) throw new Error("Source did not confirm the exact proposal ref");
  const created = sourceObject(await job.createDraft(title, notes));
  const number = sourceNumber(created.number);
  // Use the identity returned by the successful POST. The branch-filtered
  // list is for discovery and might not reflect a newly created draft yet.
  const saved = matchingPull(await remote.selfProposal(number, true));
  if (!saved.draft) throw new Error("Source created the release proposal without draft status");
  if (!(await currentRef())) throw new Error("Source did not confirm the draft's exact Git ref");
  return { ...saved, head, version: plan.review.version, created: true };
}
