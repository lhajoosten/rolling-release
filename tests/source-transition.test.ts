import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
