import assert from "node:assert/strict";
import test from "node:test";
import {
  sourceTarget,
  proposalProof,
  releaseFiles,
  verifyRunLog,
} from "../scripts/source-target.mjs";
import { exactDraft } from "../scripts/source-refresh.ts";
import { verifyCargoLanding } from "../scripts/source-cargo.ts";

const uk = sourceTarget("lhajoosten/upkeep-bot");
const lg = sourceTarget("lhajoosten/lint-gate");
const scope = { node: null, python: null, cargo: "" };
const validation = [
  {
    ecosystem: "cargo",
    command: "cargo metadata --locked --offline --format-version 1",
    ok: true,
    detail: "completed",
  },
];

void test("Source targets bind the repository, Cargo scope and locked offline check", () => {
  assert.throws(() => sourceTarget("other/upkeep-bot"));
  assert.throws(() => sourceTarget(""));
  assert.notEqual(uk.id, lg.id);
  for (const target of [uk, lg]) {
    assert.deepEqual(releaseFiles(target, scope, validation), [
      "CHANGELOG.md",
      "Cargo.lock",
      "Cargo.toml",
    ]);
    assert.throws(() => releaseFiles(target, { ...scope, node: "" }, validation));
    assert.throws(() => releaseFiles(target, scope, []));
    assert.throws(() => releaseFiles(target, scope, [{ ...validation[0], ok: false }]));
  }
  assert.throws(() => releaseFiles(sourceTarget(), scope, validation));
});

void test("Only one exact protected plan line for this repository can authorize the App draft", () => {
  const args = ["1".repeat(40), "2".repeat(40), "sha256:" + "3".repeat(64)] as const;
  const proof = proposalProof(uk, ...args);
  const line = "plan\tGenerate the proposal using the protected Source transport\t" + proof;
  verifyRunLog(line, proof);
  for (const log of [
    line + "\n" + line,
    line.replace("plan\t", "other\t"),
    line + "extra",
    line.replace(uk.repo, lg.repo),
  ])
    assert.throws(() => verifyRunLog(log, proof));
  const draft = { source: args[0], head: args[1], title: "chore(release): v1.0.0", body: "Notes" };
  const pr = {
    author: "rolling-release[app]",
    state: "open",
    draft: true,
    headRepo: uk.repo,
    head: "release/next",
    base: "main",
    headSha: draft.head,
    baseSha: draft.source,
    title: draft.title,
    body: draft.body,
  };
  assert.ok(exactDraft(pr, draft, uk));
  assert.ok(!exactDraft(pr, draft, lg));
  assert.ok(!exactDraft({ ...pr, author: uk.merger }, draft, uk));
});

void test("Cargo publication refuses unrelated manifest and lockfile edits even with the intended version", () => {
  const before = new Map([
    ["Cargo.toml", '[package]\nname = "lint-gate"\nversion = "0.11.1"\n'],
    ["Cargo.lock", 'version = 4\n\n[[package]]\nname = "lint-gate"\nversion = "0.11.1"\n'],
  ]);
  const read = (path: string) => before.get(path) ?? "";
  const check = (changed = "") =>
    verifyCargoLanding(
      [...before.keys()],
      read,
      (path) => read(path).replace("0.11.1", "1.0.0") + (path === changed ? "# unreviewed\n" : ""),
      "0.11.1",
      "1.0.0",
    );
  check();
  for (const file of before.keys()) assert.throws(() => check(file));
});
