import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { publishLandedSourcePilot } from "../../src/source/publish.ts";
import { buildHead, checkJob, repository } from "./release-draft.mjs";
import { compute } from "./release-preview.mjs";
import { stableBody, stableDraft, stableTitle } from "./release-envelope.mjs";
import { checkMerge, reconstruct, releaseState } from "./release-publish.mjs";

const landing = "a".repeat(40);
const tag = "v1.2.3";
const expected = { landing, tag, notes: "Reviewed notes\n", number: 12, tree: "b".repeat(40) };
const pr = {
  number: 12,
  state: "merged",
  draft: false,
  author: "tanstack-source",
  headRepo: repository,
  head: "release/next",
  base: "main",
  headSha: "c".repeat(40),
  title: "chore(release): prepare " + tag,
  body: expected.notes,
  mergeCommitSha: landing,
};
const release = {
  tag,
  name: tag,
  targetOid: landing,
  body: expected.notes,
  draft: false,
  prerelease: false,
  files: [],
};

test("publication and planning share the exact protected job context", () => {
  const forge = "http://runner.invalid/api/v1";
  const env = {
    TSS_REPO: repository,
    TSS_FORGE_URL: forge,
    DRAFT_FORGE: forge,
    TSS_TOKEN: "test-only",
    TANSTACK_SOURCE_JOB_ID: "job",
    TANSTACK_SOURCE_SHA: landing,
    DRAFT_HEAD: landing,
    DRAFT_TRUST: "protected",
    DRAFT_REF: "refs/heads/main",
    DRAFT_EVENT: "push",
  };
  assert.equal(checkJob(env, landing), forge + "/repos/" + repository);
  for (const edit of [
    { DRAFT_TRUST: "trusted" },
    { DRAFT_EVENT: "pull_request" },
    { TSS_REPO: "other/repository" },
    { DRAFT_HEAD: pr.headSha },
    { DRAFT_REF: "refs/heads/topic" },
  ]) {
    assert.throws(() => checkJob({ ...env, ...edit }, landing));
  }
});

test("only the merged native proposal with the exact title, body and tree qualifies", () => {
  const commit = { sha: pr.headSha, tree: expected.tree };
  checkMerge(pr, expected, commit);
  for (const edit of [
    { number: 0 },
    { author: "human" },
    { draft: true },
    { state: "open" },
    { head: "feature" },
    { base: "release" },
    { headRepo: "fork/project" },
    { mergeCommitSha: pr.headSha },
    { title: "other" },
    { body: "other" },
    { headSha: landing },
  ]) {
    assert.throws(() => checkMerge({ ...pr, ...edit }, expected, commit));
  }
  assert.throws(() => checkMerge(pr, expected, { ...commit, tree: landing }));
});

test("rejects invalid recovery inputs before reading evidence", async () => {
  await assert.rejects(reconstruct(".", landing, "main", null), /latest release/);
});

test("rejects conflicting refs, notes, targets and draft releases", () => {
  const ref = "refs/tags/" + tag;
  const refs = new Map([[ref, landing]]);
  assert.throws(() => releaseState(expected, new Map([[ref, pr.headSha]]), null));
  assert.throws(() => releaseState(expected, new Map(), release));
  for (const edit of [
    { targetOid: pr.headSha },
    { draft: true },
    { prerelease: true },
    { body: "other" },
    { name: "other" },
    { tag: "other" },
    { files: [{}] },
  ]) {
    assert.throws(() => releaseState(expected, refs, { ...release, ...edit }));
  }
});

test("a repeated publication only reads the exact tag and release", async () => {
  const refs = new Map();
  const writes = [];
  let raw = null;
  const publish = () =>
    publishLandedSourcePilot(
      expected,
      async () => releaseState(expected, refs, raw),
      async (name, sha) => {
        refs.set("refs/tags/" + name, sha);
        writes.push(name);
      },
      async (name, body) => {
        raw = { ...release, name, body };
        writes.push(body);
      },
    );
  assert.equal((await publish()).reused, false);
  assert.equal((await publish()).reused, true);
  assert.deepEqual(writes, [tag, expected.notes]);
});

test("stable publication regenerates the tracked record and requires approval on the exact merged head", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "stable-source-landing-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "core.autocrlf", "false");
  const commit = (title) => {
    git("add", ".");
    git("commit", "-qm", title);
    return git("rev-parse", "HEAD");
  };
  const pin = "4".repeat(40);
  mkdirSync(join(root, ".source", "workflows"), { recursive: true });
  writeFileSync(
    join(root, ".source", "workflows", "rolling-release.ts"),
    "import { rollingRelease } from 'src:lhajoosten/rolling-release@" +
      pin +
      "/.source/rolling-release.ts'\n",
  );
  writeFileSync(join(root, "package.json"), '{"name":"example","version":"1.2.3"}\n');
  writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## v1.2.3\n\nOriginal.\n");
  const baseline = commit("stable release");
  git("tag", "v1.2.3");
  writeFileSync(join(root, "feature"), "feature\n");
  const base = commit("custom squash without a hint");
  const feature = {
    number: 7,
    title: "feat(core): add feature",
    body: "",
    author: "maintainer",
    mergedBy: "maintainer",
    mergedAt: 10,
    base: "main",
    head: "feature",
    headRepo: repository,
    baseSha: baseline,
    headSha: base,
    mergeCommitSha: base,
    state: "merged",
  };
  let merged, reviews, releaseHead;
  const read = (path) => {
    if (path === "/pulls/7") return feature;
    if (path === "/pulls/12") return merged;
    if (path === "/pulls?state=closed") return { items: [merged, feature], next: null };
    if (path === "/pulls/12/checks") return reviews;
    assert.equal(path, "/commits/" + releaseHead);
    return {
      sha: releaseHead,
      tree: git("rev-parse", releaseHead + "^{tree}"),
      parents: git("show", "-s", "--format=%P", releaseHead).split(" "),
    };
  };
  const plan = await compute(root, repository, read, pin, base, [7], true);
  const makeLanding = async (candidate) => {
    releaseHead = await buildHead(root, candidate, stableTitle);
    const landed = git(
      "commit-tree",
      releaseHead + "^{tree}",
      "-p",
      base,
      "-m",
      "reviewed release",
    );
    merged = {
      ...pr,
      title: stableTitle,
      body: stableBody,
      baseSha: base,
      headSha: releaseHead,
      mergeCommitSha: landed,
      mergedAt: 11,
      mergedBy: "maintainer",
    };
    return landed;
  };
  const landed = await makeLanding(plan);
  const rules = {
    requirePull: true,
    requireUpToDate: true,
    requireLinearHistory: true,
    dismissStaleApprovals: true,
    requiredApprovals: 1,
  };
  const approved = {
    approvals: 1,
    stale: 0,
    changesRequestedBy: [],
    ownersMissing: [],
    openThreads: 0,
  };
  reviews = { base: "main", headSha: releaseHead, rules, reviews: approved };
  const replay = (revision = landed) => reconstruct(root, revision, revision, base, read, compute);
  assert.deepEqual(
    { ...(await replay()), notes: undefined },
    {
      landing: landed,
      tag: "v1.3.0",
      proposal: stableDraft,
      source: base,
      notes: undefined,
      number: 12,
      tree: git("rev-parse", landed + "^{tree}"),
    },
  );
  reviews.reviews = { ...approved, approvals: 0, stale: 1 };
  await assert.rejects(replay(), /requires approval/);
  reviews.reviews = approved;
  reviews.headSha = base;
  await assert.rejects(replay(), /exact proposal head/);
  reviews.headSha = releaseHead;
  merged.baseSha = baseline;
  await assert.rejects(replay(), /exact reviewed Source release PR/);

  const tampered = { ...plan, files: new Map(plan.files) };
  const record = ".rolling-release/review.json";
  const persisted = JSON.parse(plan.files.get(record));
  tampered.files.set(record, JSON.stringify({ ...persisted, version: "8.0.0" }, null, 2) + "\n");
  await assert.rejects(replay(await makeLanding(tampered)), /does not reproduce/);
  delete persisted.proposal;
  tampered.files.set(record, JSON.stringify(persisted, null, 2) + "\n");
  await assert.rejects(replay(await makeLanding(tampered)), /migrate explicitly/);
});
