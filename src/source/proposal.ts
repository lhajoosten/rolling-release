import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { verifyGeneratedTree } from "../controller/cycle.ts";
import { ancestor, blob, git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { gitEnvironment } from "../git.ts";
import { fetchSourceHead, planFromSource, sourceCheckoutOrigin } from "./lifecycle.ts";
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
    const { head, pack } = await preparePilotCommit({
      root,
      source,
      title,
      files: plan.files,
      includePack: true,
    });
    const proposal = await remote.pilotProposal(
      { source, head, title, notes: plan.review.markdown, pack },
      readRefs,
    );
    return { ...proposal, version: plan.review.version, source };
  } finally {
    await rmdir(lock);
  }
}

export async function preparePilotCommit({
  root,
  source,
  title,
  files,
  includePack = false,
  author = "rolling-release[app]",
  previous,
}: {
  root: string;
  source: string;
  title: string;
  files: ReadonlyMap<string, string | Uint8Array>;
  includePack?: boolean;
  author?: string;
  previous?: string | undefined;
}) {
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
    const parents = previous === undefined ? ["-p", source] : ["-p", source, "-p", sha(previous)];
    const head = sha(
      run(["commit-tree", tree, ...parents, "-m", title])
        .toString()
        .trim(),
    );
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

export async function pushNewSourceProposal(root: string, head: string, previous?: string) {
  const directory = await mkdtemp(join(tmpdir(), "source-push-"));
  try {
    // Compare the advertised old ref, then let receive-pack compare it again
    // when applying the normal, non-forced update.
    await writeFile(
      join(directory, "pre-push"),
      [
        "#!/bin/sh",
        "read -r local_ref local_oid remote_ref old_oid || exit 1",
        'test "$remote_ref" = refs/heads/release/next || exit 1',
        previous === undefined
          ? 'case "$old_oid" in ""|*[!0]*) exit 1 ;; esac'
          : 'test "$old_oid" = ' + sha(previous) + " || exit 1",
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
    throw new Error(
      previous === undefined
        ? "Cannot create the absent Source release/next ref"
        : "Cannot compare and fast-forward the Source release/next ref",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// A normal fast-forward refresh keeps the old proposal as second parent.
// Never accept an arbitrary merge, even when its subject and version match.
async function verifyRefresh(
  root: string,
  remote: SourceReader,
  {
    source,
    head,
    expected,
    title,
  }: { source: string; head: string; expected: string; title: string },
) {
  await fetchSourceHead(root, head);
  const parents = (await git(root, "show", "-s", "--format=%P", head)).trim().split(" ");
  const previous = parents[1];
  if (
    parents.length !== 2 ||
    parents[0] !== source ||
    !previous ||
    (await git(root, "show", "-s", "--format=%B", head)).trim() !== title ||
    (await git(root, "rev-parse", head + "^{tree}")) !==
      (await git(root, "rev-parse", expected + "^{tree}"))
  )
    throw new Error("Source refresh differs from the exact generated proposal");

  await verifyPreviousProposal(root, remote, previous, source);
}

export async function createNativeProposal({
  root,
  remote,
  job,
  source,
  numbers,
  readRefs,
  origin,
}: {
  root: string;
  remote: SourceReader;
  job: Pick<ReturnType<typeof requireSourceJob>, "createDraft">;
  source: string;
  numbers: readonly number[];
  readRefs: () => Promise<ReadonlyMap<string, string>>;
  origin: string;
}) {
  const plan = await planFromSource(root, remote, source, source, numbers);
  if (plan.kind !== "release") return plan;
  const title = "chore(release): prepare v" + plan.review.version;
  const notes = plan.review.markdown;
  const { head } = await preparePilotCommit({
    root,
    source,
    title,
    files: plan.files,
    includePack: false,
    author: "Rolling Release CI",
  });
  async function currentRef(expected?: string) {
    const refs = await readRefs();
    const current = refs.get(proposalRef);
    if (refs.get("refs/heads/main") !== source || (expected && current !== expected))
      throw new Error("Source main or release/next conflicts with the expected plan");
    return current;
  }
  function matchingPull(pull: Awaited<ReturnType<SourceReader["selfProposal"]>>, expected: string) {
    if (
      wrongProposalOrigin(pull, remote.repository) ||
      pull.baseSha !== source ||
      pull.headSha !== expected ||
      pull.title !== title ||
      pull.body !== notes
    )
      throw new Error("Open Source proposal differs from the exact plan");
    return { number: pull.number, draft: pull.draft };
  }
  const current = await currentRef();
  const open = await remote.openSelfProposal();
  if (open) {
    const reuseProposal = async () => {
      if (!current) throw new Error("Source proposal has no matching branch");
      const existing = matchingPull(open, current);
      if (current !== head) {
        await verifyRefresh(root, remote, { source, head: current, expected: head, title });
        const confirmed = matchingPull(await remote.selfProposal(existing.number), current);
        if (confirmed.draft !== existing.draft)
          throw new Error("Source proposal draft status changed");
      }
      await currentRef(current);
      return { ...existing, head: current, version: plan.review.version, created: false };
    };
    return reuseProposal();
  }
  if (current && current !== head)
    throw new Error("Source main or release/next conflicts with the expected plan");
  if (!current) {
    if ((await sourceCheckoutOrigin(root, remote.repository)) !== origin)
      throw new Error("Source changed the protected checkout's Git origin");
    await pushNewSourceProposal(root, head);
  }
  await currentRef(head);
  const created = sourceObject(await job.createDraft(title, notes));
  const number = sourceNumber(created.number);
  // Use the identity returned by the successful POST. The branch-filtered
  // list is for discovery and might not reflect a newly created draft yet.
  const saved = matchingPull(await remote.selfProposal(number, true), head);
  if (!saved.draft) throw new Error("Source created the release proposal without draft status");
  await currentRef(head);
  return { ...saved, head, version: plan.review.version, created: true };
}
async function verifyPreviousProposal(
  root: string,
  remote: SourceReader,
  previous: string,
  source: string,
) {
  const priorBase = sha((await git(root, "rev-parse", previous + "^1")).trim());
  if (
    priorBase === source ||
    !(await ancestor(root, priorBase, source)) ||
    (await ancestor(root, previous, source))
  )
    throw new Error("Source refresh has no earlier proposal base");

  // Only take number hints from the previous record. Reconstruct the old
  // release from native merged PRs and compare every generated byte.
  const record = await blob(root, previous, ".rolling-release/review.json");
  if (!record) throw new Error("Missing previous Source proposal record");
  const { changes } = sourceObject(JSON.parse(record));
  if (!Array.isArray(changes) || changes.length > 1000)
    throw new Error("Invalid previous Source proposal changes");
  const prior = await planFromSource(
    root,
    remote,
    priorBase,
    priorBase,
    changes.map((change) => sourceNumber(sourceObject(change).number)),
  );
  if (prior.kind !== "release") throw new Error("Expected a previous Source proposal");
  await verifyGeneratedTree(root, priorBase, previous, prior.files);
}
function wrongProposalOrigin(
  pull: Awaited<ReturnType<SourceReader["selfProposal"]>>,
  repository: string,
) {
  return (
    pull.state !== "open" ||
    pull.author !== "tanstack-source" ||
    typeof pull.draft !== "boolean" ||
    pull.headRepo !== repository ||
    pull.base !== "main" ||
    pull.head !== "release/next"
  );
}
