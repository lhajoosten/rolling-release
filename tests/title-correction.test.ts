import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestTitle } from "../src/domain/release/title-correction.ts";
import { parseReleaseConfig } from "../src/domain/config/release-config.ts";

void test("correction defaults on and only a boolean can override it", () => {
  for (const contents of [null, "{}", '{"autoCorrectPrTitle":true}'])
    assert.equal(parseReleaseConfig(contents).autoCorrectPrTitle, true);
  assert.equal(parseReleaseConfig('{"autoCorrectPrTitle":false}').autoCorrectPrTitle, false);
  for (const value of ["false", 1, null])
    assert.throws(
      () => parseReleaseConfig(JSON.stringify({ autoCorrectPrTitle: value })),
      /boolean/u,
    );
  assert.throws(() => parseReleaseConfig('{"autoCorrect":true}'), /Unknown setting/u);
});

void test("normalize casing and spacing without changing the subject or breaking marker", () => {
  assert.equal(
    suggestTitle("Fix(API)!: remove legacy endpoint", "work", []),
    "fix(api)!: remove legacy endpoint",
  );
  assert.equal(suggestTitle("  FEAT(ui):   Keep Case  ", "work", []), "feat(ui): Keep Case");
  assert.equal(suggestTitle("fix(api): retain settings", "work", ["feat(ui): update"]), null);
});

void test("recover informal or unscoped titles from consistent commit evidence", () => {
  const commits = ["fix(api): correct parser", "fix(api): add coverage"];
  for (const title of ["Handle missing headers", "fix: Handle missing headers"])
    assert.equal(
      suggestTitle(title, "fix/42-headers", commits),
      "fix(api): Handle missing headers",
    );
  assert.equal(
    suggestTitle("fix!: Remove endpoint", "fix/old", ["fix(api)!: remove endpoint"]),
    "fix(api)!: Remove endpoint",
  );
});

void test("decline ambiguous or unsafe edits", () => {
  const commits = ["fix(api): correct parser"];
  for (const [title, branch, messages] of [
    ["Informal", "fix/headers", []],
    ["Informal", "feat/headers", commits],
    ["Informal", "work", [...commits, "feat(api): new feature"]],
    ["Informal", "work", [...commits, "fix(ui): render"]],
    ["Informal", "work", [...commits, "other changes"]],
    ["Informal", "work", ["fix(api): change\n\nBREAKING CHANGE: remove headers"]],
    ["Informal", "work", ["fix(api): change\n\n  BREAKING-CHANGE: remove headers"]],
    ["feat: add headers", "work", commits],
    ["fix!: delete headers", "work", commits],
    ["unknown: headers", "work", commits],
    ["fix(bad scope): headers", "work", commits],
    ["fix(API): test\n::error::payload", "work", commits],
    ["  ", "work", commits],
  ] as const)
    assert.equal(suggestTitle(title, branch, messages), null);
});
