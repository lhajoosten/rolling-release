import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGitPort } from "../src/adapters/git.ts";

async function withGitRepo(
  run: (root: string, git: (...args: string[]) => string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-git-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  try {
    await run(root, git);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function initRepo(git: (...args: string[]) => string): void {
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
}

void test("Given a directory that is not a repository, When the snapshot is read, Then it reports not-repository", async () => {
  await withGitRepo(async (root) => {
    const snapshot = await createGitPort(root).readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "not-repository");
  });
});

void test("Given a committed and tagged repository, When the snapshot is read, Then branch, HEAD and tags are observed", async () => {
  await withGitRepo(async (root, git) => {
    initRepo(git);
    git("commit", "--allow-empty", "-m", "chore(fixture): seed");
    git("tag", "v1.0.0");

    const snapshot = await createGitPort(root).readSnapshot();
    assert.equal(snapshot.ok, true);
    if (!snapshot.ok) return;
    assert.equal(snapshot.currentBranch, "main");
    assert.match(snapshot.headSha ?? "", /^[a-f0-9]{40}$/u);
    assert.deepEqual(snapshot.tags, [{ name: "v1.0.0", commitSha: snapshot.headSha }]);
  });
});

void test("Given a shallow clone, When the snapshot is read, Then it reports shallow-history", async () => {
  await withGitRepo(async (source, git) => {
    initRepo(git);
    git("commit", "--allow-empty", "-m", "chore(fixture): seed");
    git("tag", "v1.0.0");
    git("commit", "--allow-empty", "-m", "chore(fixture): second");

    // A shallow clone reports itself as shallow regardless of content. The
    // file:// URL is required because git ignores --depth for plain local clones.
    const clone = join(source, "clone");
    execFileSync("git", ["clone", "--depth", "1", `file://${source}`, clone], {
      encoding: "utf8",
      stdio: "pipe",
    });

    const snapshot = await createGitPort(clone).readSnapshot();
    assert.equal(snapshot.ok, false);
    if (!snapshot.ok) assert.equal(snapshot.reason, "shallow-history");
  });
});

void test("Given a repository, When commit existence is checked, Then present, absent and malformed ids are distinct", async () => {
  await withGitRepo(async (root, git) => {
    initRepo(git);
    git("commit", "--allow-empty", "-m", "chore(fixture): seed");
    const head = git("rev-parse", "HEAD");

    const port = createGitPort(root);
    assert.equal(await port.commitExists(head), true);
    assert.equal(await port.commitExists("b".repeat(40)), false);
    assert.equal(await port.commitExists("not-a-sha"), false);
  });
});

void test("Given a repository with history, When branch and ancestry are queried, Then exact results are returned", async () => {
  await withGitRepo(async (root, git) => {
    initRepo(git);
    git("commit", "--allow-empty", "-m", "chore(fixture): first");
    const first = git("rev-parse", "HEAD");
    git("commit", "--allow-empty", "-m", "chore(fixture): second");
    const second = git("rev-parse", "HEAD");

    const port = createGitPort(root);
    assert.equal(await port.branchCommit("main"), second);
    assert.equal(await port.branchCommit("missing"), null);
    assert.equal(await port.branchCommit("bad branch"), null);
    assert.equal(await port.isAncestor(first, second), true);
    assert.equal(await port.isAncestor(second, first), false);
    assert.equal(await port.isAncestor("not-a-sha", second), false);
  });
});
