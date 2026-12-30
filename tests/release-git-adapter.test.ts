import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createReleaseGitPort } from "../src/adapters/release-git.ts";

type Git = (...args: string[]) => string;

function gitEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const key of Object.keys(environment))
    if (key.startsWith("GIT_AUTHOR_") || key.startsWith("GIT_COMMITTER_")) delete environment[key];
  return environment;
}

async function withGitRepo(run: (root: string, git: Git) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-git-plan-"));
  const git: Git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: gitEnvironment(),
    }).trim();
  try {
    await run(root, git);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function initRepo(git: Git, objectFormat: "sha1" | "sha256" = "sha1"): void {
  git("init", ...(objectFormat === "sha256" ? ["--object-format=sha256"] : []), "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
}

async function withFakeGit(
  control: "format" | "head" | "tags",
  run: (port: ReturnType<typeof createReleaseGitPort>) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-git-fake-"));
  const bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh
case "$*" in
  *"rev-parse --is-inside-work-tree"*) echo true ;;
  *"rev-parse --is-shallow-repository"*) echo false ;;
  *"rev-parse --show-object-format"*)
    if [ "$FAKE_GIT_CASE" = format ]; then exit 1; else echo sha1; fi ;;
  *"symbolic-ref"*) echo main ;;
  *"rev-parse --verify HEAD"*)
    if [ "$FAKE_GIT_CASE" = head ]; then echo not-a-sha; else echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; fi ;;
  *"for-each-ref"*)
    if [ "$FAKE_GIT_CASE" = tags ]; then printf 'refs/tags/v1.2.3\\000short\\000\\n'; fi ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  await chmod(join(bin, "git"), 0o755);
  const originalPath = process.env.PATH;
  const originalCase = process.env.FAKE_GIT_CASE;
  process.env.PATH = `${bin}:${originalPath ?? ""}`;
  process.env.FAKE_GIT_CASE = control;
  try {
    await run(createReleaseGitPort(root));
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalCase === undefined) delete process.env.FAKE_GIT_CASE;
    else process.env.FAKE_GIT_CASE = originalCase;
    await rm(root, { recursive: true, force: true });
  }
}

void test("[RR-004] Given a directory outside Git, When the snapshot is read, Then it fails closed", async () => {
  await withGitRepo(async (root) => {
    const snapshot = await createReleaseGitPort(root).readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "not-repository");
  });
});

void test("[RR-004] Given exact tag refs, When the snapshot is read, Then branches cannot enter the tag namespace", async () => {
  await withGitRepo(async (root, git) => {
    initRepo(git);
    git("commit", "--allow-empty", "-m", "chore: seed");
    git("tag", "v1.2.3");
    git("tag", "-a", "v2.0.0", "-m", "v2.0.0");
    git("branch", "tags/v1.10.0");
    git("remote", "add", "origin", "git@source.tanstack.com:acme/widget.git");

    const port = createReleaseGitPort(root);
    const snapshot = await port.readSnapshot();
    assert.equal(snapshot.ok, true);
    if (!snapshot.ok) return;
    assert.equal(snapshot.branch, "main");
    assert.equal(snapshot.objectFormat, "sha1");
    assert.deepEqual(snapshot.tags.map((tag) => tag.name).toSorted(), ["v1.2.3", "v2.0.0"]);
    assert.equal(snapshot.tags.find((tag) => tag.name === "v1.2.3")?.peeled, false);
    assert.equal(snapshot.tags.find((tag) => tag.name === "v2.0.0")?.peeled, true);
    assert.equal(await port.readOriginRepository(), "acme/widget");
  });
});

void test("[RR-004] Given a shallow clone, When the snapshot is read, Then history is rejected", async () => {
  await withGitRepo(async (source, git) => {
    initRepo(git);
    git("commit", "--allow-empty", "-m", "chore: first");
    git("commit", "--allow-empty", "-m", "chore: second");
    const clone = join(source, "clone");
    execFileSync("git", ["clone", "--depth", "1", `file://${source}`, clone], {
      encoding: "utf8",
      stdio: "pipe",
      env: gitEnvironment(),
    });

    const snapshot = await createReleaseGitPort(clone).readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "shallow-history");
  });
});

void test("[RR-004] Given corrupt packed tags, When the snapshot is read, Then tag reading fails", async () => {
  await withGitRepo(async (root, git) => {
    initRepo(git);
    git("commit", "--allow-empty", "-m", "chore: seed");
    await rm(join(root, ".git", "refs", "tags"), { recursive: true, force: true });
    await writeFile(
      join(root, ".git", "packed-refs"),
      "# pack-refs with: peeled fully-sorted\nnot-an-oid\trefs/tags/bad\n",
      "utf8",
    );

    const snapshot = await createReleaseGitPort(root).readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "tag-read-failed");
  });
});

void test("[RR-004] Given malformed Git control-plane data, When the snapshot is read, Then every failure stays typed", async () => {
  await withFakeGit("format", async (port) => {
    const snapshot = await port.readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "format-unknown");
  });
  await withFakeGit("head", async (port) => {
    const snapshot = await port.readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "format-unknown");
  });
  await withFakeGit("tags", async (port) => {
    const snapshot = await port.readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "tag-read-failed");
  });
});

void test("[RR-008] Given origin URL variants, When the repository is read, Then only exact identities match", async () => {
  await withGitRepo(async (root, git) => {
    const port = createReleaseGitPort(root);
    assert.equal(await port.readOriginRepository(), null);
    initRepo(git);
    git("remote", "add", "origin", "https://source.tanstack.com/too/deep/path");
    assert.equal(await port.readOriginRepository(), null);
    git("remote", "set-url", "origin", "https://source.tanstack.com/@acme/widget");
    assert.equal(await port.readOriginRepository(), "acme/widget");
  });
});

void test("[RR-005] Given merged history, When ranges and commits are read, Then first-parent and complete evidence stay distinct", async () => {
  await withGitRepo(async (root, git) => {
    initRepo(git);
    await writeFile(join(root, "CHANGELOG.md"), "# Changelog", "utf8");
    git("add", "CHANGELOG.md");
    git("commit", "-m", "chore: first");
    const first = git("rev-parse", "HEAD");
    git("checkout", "-b", "feature", first);
    git("commit", "--allow-empty", "-m", "feat: side");
    const side = git("rev-parse", "HEAD");
    git("checkout", "main");
    git("merge", "--no-ff", "feature", "-m", "Merge feature");
    const merge = git("rev-parse", "HEAD");

    const port = createReleaseGitPort(root);
    assert.equal(await port.isAncestor(first, merge), true);
    assert.equal(await port.isAncestor(merge, first), false);
    assert.equal(await port.isAncestor("not-a-sha", merge), false);
    assert.deepEqual(await port.readFirstParentRange(first, merge), [merge]);
    assert.deepEqual(
      await port.readCommitRange(first, merge).then((value) => value?.toSorted()),
      [merge, side].toSorted(),
    );
    assert.equal(await port.readFirstParentRange("not-a-sha", merge), null);
    assert.equal(await port.readCommitRange(first, "d".repeat(40)), null);

    const rootCommit = await port.readCommit(first);
    assert.deepEqual(rootCommit, {
      sha: first,
      tree: git("rev-parse", `${first}^{tree}`),
      parents: [],
      subject: "chore: first",
      authorName: "Fixture",
      authorEmail: "fixture@example.invalid",
    });
    const mergeCommit = await port.readCommit(merge);
    assert.deepEqual(mergeCommit?.parents.toSorted(), [first, side].toSorted());
    assert.equal(await port.readCommit("d".repeat(40)), null);
    assert.equal(await port.readCommit("not-a-sha"), null);

    assert.equal(await port.readTrackedFile(first, "CHANGELOG.md"), "# Changelog");
    await writeFile(join(root, "CHANGELOG.md"), "# Dirty working tree\n", "utf8");
    assert.equal(await port.readTrackedFile(first, "CHANGELOG.md"), "# Changelog");
    assert.equal(await port.readTrackedFile(first, "missing.txt"), null);
    assert.equal(await port.readTrackedFile(first, "../secret"), null);
    assert.equal(await port.readTrackedFile(first, "a//b"), null);
    assert.equal(await port.readTrackedFile(first, "a/./b"), null);
    assert.equal(await port.readTrackedFile(first, "a/../b"), null);
    assert.equal(await port.readTrackedFile(first, "a$b"), null);
    assert.equal(await port.readTrackedFile("not-a-sha", "CHANGELOG.md"), null);
  });
});

void test("[RR-008] Given unreadable tracked bytes or a directory, When inspected, Then neither is an absent file", async () => {
  await withGitRepo(async (root, git) => {
    initRepo(git);
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "docs", "CHANGELOG.md"), Buffer.from([0x61, 0xff]));
    git("add", "docs");
    git("commit", "-m", "chore: record changelog");
    const sha = git("rev-parse", "HEAD");
    const port = createReleaseGitPort(root);
    await assert.rejects(
      port.readTrackedFile(sha, "docs/CHANGELOG.md"),
      /Cannot read tracked file/u,
    );
    await assert.rejects(port.readTrackedFile(sha, "docs"), /regular file/u);
    await assert.rejects(
      port.readTrackedFile("d".repeat(40), "missing.txt"),
      /inspect tracked path/u,
    );
  });
});
