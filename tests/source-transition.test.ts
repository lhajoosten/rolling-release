import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sourceTarget } from "../scripts/source-target.mjs";
import { selfPlan } from "../scripts/self-plan.ts";

const subject = "docs: repair README table alignment regressed by #280";

void test("Replaying the historical repair as a new commit still requires scope", () => {
  const root = mkdtempSync(join(tmpdir(), "rr-scope-"));
  const script = fileURLToPath(new URL("../scripts/check-commit-range.ts", import.meta.url));
  const run = (file: string, ...args: string[]) =>
    spawnSync(file, args, {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
    });
  try {
    assert.equal(run("git", "init", "-q").status, 0);
    for (const message of [
      "chore(test): start history",
      subject,
      "docs(readme): repair alignment",
    ]) {
      assert.equal(
        run(
          "git",
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.invalid",
          "commit",
          "-q",
          "--allow-empty",
          "-m",
          message,
        ).status,
        0,
      );
    }
    const check = (from: string, to: string) =>
      run(process.execPath, script, "--from", from, "--to", to);
    const denied = check("HEAD~2", "HEAD~1");
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /Invalid subject/u);
    const ok = check("HEAD~1", "HEAD");
    assert.equal(ok.status, 0, ok.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("Only a verified no-release result or explicit preview can finish without a hosted writer", () => {
  const source = "a".repeat(40);
  const plan = {
    schema: 1,
    stage: "plan",
    source,
    result: "planned",
    exitCode: 0,
    code: null,
    planId: "sha256:" + "b".repeat(64),
  };
  assert.doesNotThrow(() => selfPlan(plan, source, "preview"));
  assert.throws(() => selfPlan(plan, source, "push"), /proposal/i);
  assert.doesNotThrow(() => selfPlan({ ...plan, result: "no-release" }, source, "push"));
  for (const invalid of [
    null,
    {},
    { ...plan, stage: "publish" },
    { ...plan, source: "b".repeat(40) },
    { ...plan, result: "pending" },
    { ...plan, result: "blocked" },
    { ...plan, exitCode: 1 },
    { ...plan, code: "FORGE_UNAVAILABLE" },
    { ...plan, planId: null },
  ]) {
    assert.throws(() => selfPlan(invalid, source, "preview"));
  }
  assert.throws(() => selfPlan(plan, source, "retry"));
});

void test("The runner reads only the exact plan from standard input", () => {
  const source = "c".repeat(64);
  const check = fileURLToPath(new URL("../scripts/self-plan.ts", import.meta.url));
  const execute = (mode: string, input: string) =>
    spawnSync(process.execPath, [check, source, mode], {
      input,
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
  const plan = JSON.stringify({
    schema: 1,
    stage: "plan",
    source,
    result: "planned",
    exitCode: 0,
    code: null,
    planId: "sha256:" + "b".repeat(64),
  });
  assert.equal(execute("preview", plan).status, 0);
  assert.equal(execute("push", plan).status, 1);
  assert.equal(execute("preview", "").status, 1);
});

void test("Self-release verifies the exact original commit object before staging", async () => {
  const { originalObject } = await import("../scripts/source-self.ts");
  const { createHash } = await import("node:crypto");
  const tree = "a".repeat(40),
    parent = "b".repeat(40);
  const author = {
    name: "Test",
    email: "test@example.invalid",
    tz: "+0000",
    timestamp: 1700000000,
  };
  const who = "Test <test@example.invalid> 1700000000 +0000";
  const message = "docs: update examples";
  const bytes =
    "tree " +
    tree +
    "\nparent " +
    parent +
    "\nauthor " +
    who +
    "\ncommitter " +
    who +
    "\n\n" +
    message +
    "\n";
  const sha = createHash("sha1")
    .update("commit " + String(Buffer.byteLength(bytes)) + "\0" + bytes)
    .digest("hex");
  const raw = { tree, parents: [parent], author, message, sha };
  assert.equal(originalObject(sha, raw), bytes);
  assert.throws(() => originalObject(sha, { ...raw, message: "docs: different" }));
});

void test("Source draft replay requires the actual installed App and exact protected refs", async () => {
  const { exactDraft } = await import("../scripts/source-app-draft.ts");
  const d = {
    source: "1".repeat(40),
    head: "2".repeat(40),
    title: "chore(release): v2.0.0",
    body: "Notes",
  };
  const pr = {
    author: "rolling-release[app]",
    state: "open",
    draft: true,
    headRepo: "lhajoosten/rolling-release",
    head: "release/next",
    base: "main",
    headSha: d.head,
    baseSha: d.source,
    title: d.title,
    body: d.body,
  };
  assert.equal(exactDraft(pr, d, sourceTarget("lhajoosten/rolling-release")), true);
  for (const diff of [
    { author: "tanstack-source" },
    { draft: false },
    { baseSha: d.head },
    { headSha: d.source },
    { body: "changed" },
  ])
    assert.equal(
      exactDraft({ ...pr, ...diff }, d, sourceTarget("lhajoosten/rolling-release")),
      false,
    );
});

void test("Source retrieves a retained original by exact commit ID without moving the checkout", async () => {
  const { fetchOriginal } = await import("../scripts/source-self.ts");
  const dir = mkdtempSync(join(tmpdir(), "rr-original-"));
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0);
    return result.stdout.trim();
  };
  try {
    git("init", "-q");
    git("remote", "add", "protected-source", process.cwd());
    const oid = git("ls-remote", "protected-source", "HEAD").split("\t")[0]!;
    const ref = git("symbolic-ref", "HEAD");
    assert.equal(fetchOriginal(oid, "protected-source", dir), true);
    assert.equal(git("cat-file", "-t", oid), "commit");
    assert.equal(git("symbolic-ref", "HEAD"), ref);
    assert.equal(git("for-each-ref"), "");
    assert.equal(fetchOriginal("0".repeat(40), "protected-source", dir), false);
    assert.throws(() => fetchOriginal("refs/heads/main", "protected-source", dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
