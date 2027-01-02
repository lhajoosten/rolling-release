import assert from "node:assert/strict";
import test from "node:test";
import { verifyRun, verifyMirror } from "../scripts/source-delivery.ts";

const sha = "a".repeat(40);
void test("only a successful protected publisher on the release landing can trigger delivery", () => {
  const run = {
    workflow: "rolling-release",
    workflowFile: ".source/workflows/rolling-release.ts",
    trust: "protected",
    ref: "refs/heads/main",
    event: "push",
    conclusion: "success",
    headSha: sha,
    jobs: [{ key: "publish", conclusion: "success" }],
  };
  verifyRun(run, sha);
  for (const invalid of [
    { trust: "untrusted" },
    { workflowFile: "other" },
    { event: "pull_request" },
    { ref: "refs/heads/other" },
    { conclusion: "failure" },
    { headSha: "b".repeat(40) },
    { jobs: [] },
    { jobs: [{ key: "publish", conclusion: "failure" }] },
  ]) {
    assert.throws(() => verifyRun({ ...run, ...invalid }, sha));
  }
});
void test("allow missing, partial or identical mirrors and reject conflicting tags or releases", () => {
  const tag = "v2.0.1";
  const release = { targetOid: sha, tag, body: "Reviewed notes" };
  const ref = sha + "\trefs/tags/" + tag;
  const existing = {
    name: tag,
    tag_name: tag,
    body: release.body,
    target_commitish: sha,
    draft: false,
    prerelease: false,
    assets: [],
  };
  verifyMirror(release, "", null);
  verifyMirror(release, ref, null);
  verifyMirror(release, ref, existing);
  assert.throws(() => verifyMirror(release, "", existing));
  assert.throws(() => verifyMirror(release, "other", null));
  for (const invalid of [
    { body: "changed" },
    { draft: true },
    { prerelease: true },
    { target_commitish: "main" },
    { assets: ["receipt"] },
  ]) {
    assert.throws(() => verifyMirror(release, ref, { ...existing, ...invalid }));
  }
});
