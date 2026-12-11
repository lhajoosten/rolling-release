import assert from "node:assert/strict";
import { test } from "node:test";
import { mergedPushPull } from "../src/controller/push.ts";
import { Remote } from "../src/controller/remote.ts";

void test("protected push routing requires one exact and independently confirmed merge", async (t) => {
  const repository = "acme/widget";
  const landing = "a".repeat(64);
  const event = {
    ref: "refs/heads/main",
    after: landing,
    created: false,
    deleted: false,
    forced: false,
  };
  const context = {
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: event.ref,
    GITHUB_REF_PROTECTED: "true",
    GITHUB_SHA: landing,
  };
  const previous = Object.entries(context).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, context);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const summary = {
    number: 42,
    state: "closed",
    merged_at: "2026-01-01",
    merge_commit_sha: landing,
    base: { ref: "main", repo: { full_name: repository } },
  };
  let matches: unknown[] = [summary];
  let detail = { ...summary, merged: true };
  const remote = new Remote(repository, "synthetic", "release[bot]");
  const request = t.mock.method(remote, "request", async (path: string, method = "GET") => {
    assert.equal(method, "GET");
    if (path === `commits/${landing}/pulls?per_page=100`) return matches;
    assert.equal(path, "pulls/42");
    return detail;
  });

  process.env.GITHUB_REF_PROTECTED = "false";
  await assert.rejects(mergedPushPull(remote, event), /protected push/u);
  process.env.GITHUB_REF_PROTECTED = "true";
  await assert.rejects(
    mergedPushPull(remote, { ...event, ref: "refs/heads/other" }),
    /push to main/u,
  );
  await assert.rejects(mergedPushPull(remote, { ...event, forced: true }), /ordinary branch/u);
  await assert.rejects(
    mergedPushPull(remote, { ...event, after: "b".repeat(64) }),
    /match the run/u,
  );
  assert.equal(request.mock.callCount(), 0);

  assert.deepEqual(await mergedPushPull(remote, event), detail);
  matches = [{ ...summary, base: { ...summary.base, ref: "other" } }];
  assert.equal(await mergedPushPull(remote, event), null);
  matches = [summary, { ...summary, number: 43 }];
  await assert.rejects(mergedPushPull(remote, event), /Ambiguous push landing/u);
  matches = Array.from({ length: 100 }, (_, i) => ({ ...summary, number: i + 1 }));
  await assert.rejects(mergedPushPull(remote, event), /Incomplete push landing/u);
  matches = [summary];
  detail = { ...detail, merged: false };
  await assert.rejects(mergedPushPull(remote, event), /no longer matches/u);
});
