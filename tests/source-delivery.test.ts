import assert from "node:assert/strict";
import test from "node:test";
import { verifyRun, verifyMirror, transferImage } from "../scripts/source-delivery.ts";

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

void test("fresh tag verifies the pushed index independently of the tested platform config and replays without writes", () => {
  const manifest = "sha256:" + "1".repeat(64);
  const config = "sha256:" + "2".repeat(64);
  let current: string | null = null;
  let writes = 0;
  let pulls = 0;
  const io = {
    read: () => current,
    build: () => config,
    push: () => {
      writes++;
      current = manifest;
      return "tag: digest: " + manifest + " size: 856";
    },
    pull: (digest: string) => {
      assert.equal(digest, manifest);
      pulls++;
      return config;
    },
  };
  assert.equal(transferImage(io), manifest);
  assert.equal(transferImage(io), manifest);
  assert.equal(writes, 1);
  assert.equal(pulls, 2);
  current = null;
  assert.throws(() => transferImage({ ...io, pull: () => manifest }));
  current = null;
  assert.throws(() =>
    transferImage({
      ...io,
      push: () => {
        current = config;
        return "digest: " + manifest + " size: 856";
      },
    }),
  );
  current = null;
  assert.throws(() =>
    transferImage({
      ...io,
      build: () => {
        current = manifest;
        return config;
      },
    }),
  );
  assert.equal(writes, 2);
});
