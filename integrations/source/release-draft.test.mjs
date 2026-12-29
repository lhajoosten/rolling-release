import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preparePilotCommit } from "../../src/source/proposal.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildHead,
  checkJob,
  checkDraft,
  reconcileStableDraft,
  verifyRefresh,
} from "./release-draft.mjs";
import { stableBody, stableDraft, stableTitle } from "./release-envelope.mjs";

const source = "1".repeat(40);
const head = "2".repeat(40);
const title = "chore(release): prepare v1.2.3";
const repo = process.env.TSS_REPO;
const forge = "http://runner.invalid/api/v1";
const plan = { source, review: { markdown: "Reviewed notes" } };

test("only protected main push or manual jobs can create drafts", () => {
  const job = {
    TSS_REPO: repo,
    TSS_FORGE_URL: forge,
    DRAFT_FORGE: forge,
    TSS_TOKEN: "test-only",
    TANSTACK_SOURCE_SHA: source,
    TANSTACK_SOURCE_JOB_ID: "test",
    DRAFT_HEAD: source,
    DRAFT_TRUST: "protected",
    DRAFT_EVENT: "manual",
    DRAFT_REF: "refs/heads/main",
  };
  assert.equal(checkJob(job, source), forge + "/repos/" + repo);
  assert.equal(checkJob({ ...job, DRAFT_EVENT: "push" }, source), forge + "/repos/" + repo);
  for (const key of Object.keys(job)) {
    assert.throws(() => checkJob({ ...job, [key]: "" }, source));
  }
  for (const edit of [
    { TSS_REPO: "other/project" },
    { DRAFT_HEAD: head },
    { DRAFT_TRUST: "trusted" },
    { DRAFT_EVENT: "pull_request" },
    { DRAFT_REF: "refs/heads/release/next" },
    { TSS_FORGE_URL: "https://other.invalid/api/v1" },
    { TSS_TOKEN: "tsi_test" },
    { ROLLING_RELEASE_SOURCE_APP_SECRET: "not-allowed" },
    {
      TSS_FORGE_URL: "https://source.tanstack.com/api/v1",
      DRAFT_FORGE: "https://source.tanstack.com/api/v1",
    },
  ])
    assert.throws(() => checkJob({ ...job, ...edit }, source));
});

test("reuse requires exact bot ownership, draft status, both commits and release notes", () => {
  const draft = {
    number: 7,
    headRepo: repo,
    state: "open",
    author: "tanstack-source",
    head: "release/next",
    base: "main",
    draft: true,
    baseSha: source,
    headSha: head,
    title,
    body: plan.review.markdown,
  };
  assert.equal(checkDraft(draft, plan, head, title), 7);
  for (const edit of [
    { number: 0 },
    { headRepo: "other/project" },
    { author: "other" },
    { draft: false },
    { baseSha: head },
    { headSha: source },
    { state: "closed" },
    { head: "feature" },
    { base: "feature" },
    { title: "" },
    { body: "Other notes" },
    { autoMerge: {} },
  ])
    assert.throws(() => checkDraft({ ...draft, ...edit }, plan, head, title));
});

test("refresh verifies both trees, parent order, title and release boundary", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "refresh-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "fixture@example.invalid");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "next");
  const newBase = git("rev-parse", "HEAD");
  const files = new Map([
    [".rolling-release/review.json", JSON.stringify({ changes: [{ number: 7 }] })],
  ]);
  const prior = {
    kind: "release",
    source: base,
    files,
    baseline: base,
    review: { version: "1.2.3" },
  };
  const updated = { source: newBase, baseline: base };
  const previous = (await preparePilotCommit({ root, source: base, files, title })).head;
  const expected = (
    await preparePilotCommit({
      root,
      source: newBase,
      files: new Map([["CHANGELOG.md", "new"]]),
      title,
    })
  ).head;
  const merge = (a, b, tree, subject) =>
    git("commit-tree", tree + "^{tree}", "-p", a, "-p", b, "-m", subject);
  const good = merge(newBase, previous, expected, title);
  const rebuild = (sha, numbers) => {
    assert.equal(sha, base);
    assert.deepEqual(numbers, [7]);
    return prior;
  };
  const verify = (candidate, fn = rebuild) =>
    verifyRefresh(root, candidate, expected, updated, title, fn);
  await verify(good);
  for (const bad of [
    expected,
    merge(previous, newBase, expected, title),
    merge(newBase, previous, previous, title),
    merge(newBase, previous, expected, "wrong"),
  ]) {
    await assert.rejects(verify(bad), /does not match/);
  }
  await assert.rejects(
    verify(good, () => ({ ...prior, baseline: newBase })),
    /boundary/,
  );
  const altered = new Map([...files, ["unreviewed", "file"]]);
  const bad = (await preparePilotCommit({ root, source: base, files: altered, title })).head;
  await assert.rejects(verify(merge(newBase, bad, expected, title)), /Earlier proposal differs/);
});

test("stable Source drafts refresh in place only while unreviewed and on the compared ref", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "stable-source-draft-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "fixture@example.invalid");
  const next = (subject) => {
    git("commit", "-q", "--allow-empty", "-m", subject);
    return git("rev-parse", "HEAD");
  };
  const base = next("base");
  const updated = next("add a feature");
  const currentPlan = (commit, version, numbers) => ({
    kind: "release",
    baseline: base,
    source: commit,
    review: { version },
    files: new Map([
      ["CHANGELOG.md", version + "\n"],
      [
        ".rolling-release/review.json",
        JSON.stringify({
          source: commit,
          version,
          proposal: stableDraft,
          changes: numbers.map((number) => ({ number })),
        }) + "\n",
      ],
    ]),
  });
  const initial = currentPlan(base, "1.2.4", [7]);
  const advanced = currentPlan(updated, "1.3.0", [7, 8]);
  const rebuild = (previousSource, numbers) => {
    if (previousSource === updated) {
      assert.deepEqual(numbers, [7, 8]);
      return advanced;
    }
    assert.equal(previousSource, base);
    assert.deepEqual(numbers, [7]);
    return initial;
  };
  const rules = {
    requirePull: true,
    requireUpToDate: true,
    requireLinearHistory: true,
    dismissStaleApprovals: true,
    requiredApprovals: 1,
  };
  const check = {
    approvals: 0,
    stale: 0,
    changesRequestedBy: [],
    ownersMissing: [],
    openThreads: 0,
  };
  let branch,
    pr,
    checks = check;
  let pushes = 0,
    creates = 0,
    race = false;
  let appliedBase = base;
  let readyDuringPush = false;
  let timeline = [];
  const read = (path) => {
    if (path === "/pulls?state=open&head=release%2Fnext")
      return { items: pr ? [pr] : [], next: null };
    if (path === "/pulls/10") return pr;
    if (path === "/issues/10")
      return { number: 10, kind: "pull", state: "open", timeline, next: null };
    assert.equal(path, "/pulls/10/checks");
    return { base: "main", headSha: pr.headSha, reviews: checks, rules };
  };
  const transport = {
    current: () => branch,
    async push(candidateHead, expected) {
      assert.equal(expected, branch);
      if (race) throw Error("compare failed");
      pushes++;
      branch = candidateHead;
      if (pr) pr = { ...pr, headSha: candidateHead, baseSha: appliedBase, draft: !readyDuringPush };
    },
    create() {
      creates++;
      pr = {
        number: 10,
        headRepo: repo,
        head: "release/next",
        base: "main",
        draft: true,
        state: "open",
        author: "tanstack-source",
        headSha: branch,
        baseSha: appliedBase,
        title: stableTitle,
        body: stableBody,
        reviewRequests: [],
      };
      return pr;
    },
  };
  const apply = (candidate) => reconcileStableDraft(root, candidate, read, rebuild, transport);
  const opened = await apply(initial);
  assert.equal(opened.created, true);
  assert.deepEqual(await apply(initial), { ...opened, created: false });
  assert.equal(pushes, 1);

  for (const edit of [{ draft: false }, { reviewRequests: ["maintainer"] }]) {
    const previous = pr;
    pr = { ...pr, ...edit };
    await assert.rejects(apply(advanced));
    pr = previous;
  }
  for (const findings of [{ approvals: 1 }, { stale: 1 }, { openThreads: 1 }]) {
    checks = { ...check, ...findings };
    await assert.rejects(apply(advanced), /review activity/);
  }
  checks = check;
  for (const item of [{ event: "ready_for_review" }, { id: 1 }]) {
    timeline = [item];
    await assert.rejects(apply(advanced), /review activity/);
  }
  timeline = [{ event: "head_updated" }];
  rules.requiredApprovals = 0;
  await assert.rejects(apply(advanced), /exact proposal head/);
  rules.requiredApprovals = 1;

  const original = pr;
  const tampered = { ...initial, files: new Map(initial.files) };
  tampered.files.set(
    ".rolling-release/review.json",
    tampered.files.get(".rolling-release/review.json").replace("1.2.4", "8.0.0"),
  );
  branch = await buildHead(root, tampered, stableTitle);
  pr = { ...original, headSha: branch };
  await assert.rejects(apply(advanced), /verified release plan/);
  branch = opened.head;
  pr = { ...original, title: "chore(release): prepare v1.2.4" };
  await assert.rejects(apply(advanced), /Legacy Source release proposal/);
  pr = original;

  race = true;
  await assert.rejects(apply(advanced), /compare failed/);
  assert.equal(pushes, 1);
  race = false;
  appliedBase = updated;
  const refreshed = await apply(advanced);
  assert.equal(refreshed.number, opened.number);
  assert.equal(refreshed.version, "1.3.0");
  assert.equal(refreshed.created, false);
  assert.equal(pr.title, stableTitle);
  assert.equal(pr.body, stableBody);
  assert.equal(git("show", "-s", "--format=%P", refreshed.head), updated + " " + opened.head);
  assert.deepEqual(await apply(advanced), refreshed);
  assert.equal(creates, 1);
  assert.equal(pushes, 2);
  readyDuringPush = true;
  appliedBase = next("another change");
  await assert.rejects(apply(currentPlan(appliedBase, "1.4.0", [7, 8, 9])), /reviewed draft/);
  assert.equal(pr.draft, false);
  assert.equal(git("rev-parse", branch + "^2"), refreshed.head);
  assert.equal(creates, 1);
});
