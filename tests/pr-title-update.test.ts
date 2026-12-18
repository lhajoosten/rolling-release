import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyCorrection, planCorrection, correctionTarget } from "../src/controller/pr-title.ts";
import type { GitHubRead } from "../src/github.ts";

const repository = "acme/service";
const repo = { full_name: repository };
const head = { sha: "a".repeat(40), ref: "fix/42-headers", repo };
const base = { sha: "b".repeat(40), ref: "main", repo };
const pull = {
  head,
  base,
  title: "Handle missing headers",
  number: 42,
  state: "open",
  commits: 1,
  user: { login: "author" },
};
const corrected = "fix(api): Handle missing headers";
const target = correctionTarget(pull, repository);
assert.ok(target);
const commit = { sha: head.sha, commit: { message: "fix(api): handle missing headers" } };

function fixture(...responses: unknown[]) {
  const calls: [string, string, unknown][] = [];
  const read: GitHubRead = async (url, options) => {
    calls.push([options.method ?? "", url, options.body]);
    const response = responses.shift();
    assert.notEqual(response, undefined, "unexpected GitHub request");
    return response instanceof Response ? response : Response.json(response);
  };
  return { calls, read };
}

void test("skip valid, closed, fork, Dependabot and generated proposals", () => {
  for (const change of [
    { title: corrected },
    { state: "closed" },
    { user: { login: "dependabot[bot]" } },
    { head: { ...head, repo: { full_name: "fork/service" } } },
    { head: { ...head, ref: "release/next" } },
    { head: { ...head, ref: "release/changelog-backfill" } },
  ])
    assert.equal(correctionTarget({ ...pull, ...change }, repository), null);
});

void test("use complete head-bound evidence and patch only the title once", async () => {
  const saved = { ...pull, title: corrected };
  const { calls, read } = fixture([commit], pull, saved, saved);
  assert.equal(await planCorrection(target, "read-token", read), corrected);
  await applyCorrection(target, corrected, "app-token", read);
  const url = "https://api.github.com/repos/acme/service/pulls/42";
  assert.deepEqual(calls, [
    ["GET", url + "/commits?per_page=100", undefined],
    ["GET", url, undefined],
    ["PATCH", url, JSON.stringify({ title: corrected })],
    ["GET", url, undefined],
  ]);
  assert.equal(correctionTarget(saved, repository), null);
});

void test("missing, stale and incomplete commit evidence cannot authorize a correction", async () => {
  for (const evidence of [[], [commit, commit], [{ ...commit, sha: base.sha }]]) {
    const { read } = fixture(evidence);
    assert.equal(await planCorrection(target, "read-token", read), null);
  }
});

void test("recheck the PR before writing and preserve concurrent edits", async () => {
  for (const change of [
    { title: "Another title" },
    { state: "closed" },
    { head: { ...head, sha: base.sha } },
    { base: { ...base, sha: head.sha } },
    { title: corrected },
  ]) {
    const { calls, read } = fixture({ ...pull, ...change });
    await applyCorrection(target, corrected, "app-token", read);
    assert.deepEqual(
      calls.map((c) => c[0]),
      ["GET"],
    );
  }
});

void test("fail on denied writes or an unconfirmed saved title", async () => {
  const denied = fixture(pull, new Response(null, { status: 403 }));
  await assert.rejects(applyCorrection(target, corrected, "app-token", denied.read), /403/u);
  const changed = fixture(pull, { ...pull, title: corrected }, pull);
  await assert.rejects(applyCorrection(target, corrected, "app-token", changed.read), /confirm/u);
});

void test("the workflow reads policy from the base commit and emits only encoded data", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pr-title-policy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  const config = join(root, ".rolling-release", "config.json");
  mkdirSync(join(root, ".rolling-release"));
  const event = join(root, "event.json");
  const output = join(root, "output");
  const plan = (baseSha: string) => {
    writeFileSync(
      event,
      JSON.stringify({
        pull_request: {
          ...pull,
          base: { ...base, sha: baseSha },
          title: "Fix(API)!: remove legacy endpoint",
        },
      }),
    );
    writeFileSync(output, "");
    execFileSync(process.execPath, ["scripts/correct-pr-title.ts", "plan"], {
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_REPOSITORY: repository,
        GITHUB_EVENT_PATH: event,
        GITHUB_OUTPUT: output,
        POLICY_ROOT: root,
      },
    });
    return readFileSync(output, "utf8");
  };
  git("commit", "--allow-empty", "-qm", "initial");
  const initial = git("rev-parse", "HEAD");
  writeFileSync(config, '{"autoCorrectPrTitle":false}');
  git("add", ".rolling-release/config.json");
  git("commit", "-qm", "opt out");
  writeFileSync(config, '{"autoCorrectPrTitle":true}');
  assert.equal(plan(git("rev-parse", "HEAD")), "");
  assert.equal(
    plan(initial),
    "correction=" + Buffer.from("fix(api)!: remove legacy endpoint").toString("base64") + "\n",
  );
});
