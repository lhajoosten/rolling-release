import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { planRelease, pullRequestImpact } from "../src/domain/release/core.ts";

void test("the PR gate and release planner agree on version impact", () => {
  for (const [prefix, impact, version] of [
    ["feat", "minor", "1.3.0"],
    ["fix perf revert", "patch", "1.2.4"],
    ["docs build chore ci refactor style test", "maintenance (no bump)", null],
  ] as const) {
    for (const type of prefix.split(" ")) {
      const title = type + "(ci): update workflow pins";
      assert.equal(pullRequestImpact(title), impact);
      const plan = planRelease({
        repository: "a/b",
        previousVersion: "1.2.3",
        changes: [{ number: 1, title, author: null, requiredAction: null }],
      });
      assert.equal(plan.kind === "release" ? plan.version : null, version);
    }
  }
  assert.equal(
    pullRequestImpact("chore(api-v2)!: remove legacy endpoint"),
    "major (minor before 1.0)",
  );
});

void test("reject malformed live titles without changing replay", () => {
  for (const title of [
    "fix: old",
    "new(ci): test",
    "feat(): add",
    "fix( ): test",
    "fix(API): test",
    "fix(a):  test",
    "fix(a): ...",
    "fix(ci): test\nsecond",
    "feat(ui): x\u2028y",
    "fix(api): \t",
  ]) {
    assert.equal(pullRequestImpact(title), null);
  }
  assert.equal(
    planRelease({
      repository: "a/b",
      previousVersion: null,
      changes: [{ number: 1, title: "fix: old", author: null, requiredAction: null }],
    }).kind,
    "release",
  );
});

void test("untrusted subjects never become workflow commands", () => {
  for (const [input, status] of [
    ["fix(ci): ::warning::payload\n", 0],
    ["bad\n::error::payload\n", 1],
  ] as const) {
    const run = spawnSync(process.execPath, ["scripts/check-pr-title.ts"], {
      input,
      encoding: "utf8",
    });
    assert.equal(run.status, status);
    assert.doesNotMatch(run.stdout + run.stderr, /payload/u);
    assert.match(run.stdout + run.stderr, status === 0 ? /patch/u : /chore\(ci\)/u);
  }
});
