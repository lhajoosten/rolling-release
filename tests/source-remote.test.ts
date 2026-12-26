import assert from "node:assert/strict";
import test from "node:test";
import { mergedPull, SourceReader } from "../src/source/remote.ts";

const parent = "a".repeat(40);
const head = "b".repeat(40);
const landing = "c".repeat(40);
const response = {
  number: 7,
  state: "merged",
  base: "main",
  baseSha: parent,
  head: "feature",
  headRepo: "acme/widget",
  headSha: head,
  mergeCommitSha: landing,
  mergedAt: 123,
  mergedBy: "maintainer",
  title: "fix(widget): reconnect",
  body: "",
  author: "contributor",
};
const scopes = ["pulls:read", "contents:read"];
const installation = {
  token: "fixture",
  expiresAt: Date.now() + 3_600_000,
  actions: scopes,
  repos: ["acme/widget"],
};

void test("Source reads share an installation token, refresh once on 401 and never redirect", async () => {
  let mints = 0;
  let reads = 0;
  const reader = new SourceReader("acme/widget", "install", "fixture-app", async (input, init) => {
    assert.equal(init?.redirect, "error");
    const { pathname, origin } = new URL(input instanceof Request ? input.url : input);
    assert.equal(origin, "https://source.tanstack.com");
    if (init?.method === "POST") {
      assert.equal(pathname, "/api/v1/app/installs/install/token");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture-app");
      return Response.json({ ...installation, token: "fixture-" + ++mints });
    }
    assert.equal(pathname, "/api/v1/repos/acme/widget/pulls/7");
    if (++reads === 1) return new Response("sensitive body", { status: 401 });
    return Response.json(response);
  });
  const results = await Promise.all([reader.pull(7), reader.pull(7)]);
  assert.deepEqual(
    results.map((pull) => pull.landing),
    [landing, landing],
  );
  assert.equal(mints, 2);
  assert.equal(reads, 3);
});

void test("Source rejects broad, mismatched and merge-capable installation grants", async () => {
  for (const grant of [
    { ...installation, repos: "all" },
    { ...installation, repos: ["other/widget"] },
    { ...installation, actions: [...scopes, "pulls:merge"] },
  ]) {
    const reader = new SourceReader(
      "acme/widget",
      "install",
      "fixture-app",
      async (_input, init) => {
        assert.equal(init?.method, "POST");
        return Response.json(grant);
      },
    );
    await assert.rejects(reader.pull(7), /does not match/u);
  }
  assert.throws(() => mergedPull({ ...response, mergeCommitSha: null }, 7), /unsupported/u);
  assert.throws(() => mergedPull({ ...response, number: 8 }, 7), /unsupported/u);
});
