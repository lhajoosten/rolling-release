import assert from "node:assert/strict";
import test from "node:test";
import { createSourceForgePort } from "../src/adapters/source/forge.ts";

const repository = "acme/widget";
const sha = "a".repeat(40);
const baseUrl = "https://source.example.test/api/v1/";
const metadata = {
  id: "repo-id",
  owner: "acme",
  name: "widget",
  visibility: "public",
  objectFormat: "sha1",
  defaultBranch: "main",
  archived: false,
  viewerCanAdminister: true,
  branches: ["main"],
};
const branchRules = [{ pattern: "main" }];
const tagRules = [{ pattern: "v*" }];
const releases = [{ tag: "v1.0.0", targetOid: sha, draft: false, prerelease: false }];

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

void test("Given Source read responses, When the adapter reads, Then GET-only requests map every capability", async () => {
  const requests: { url: string; method: string; authorization: string | null }[] = [];
  const adapter = createSourceForgePort({
    repository,
    token: "fixture-secret-token",
    baseUrl,
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requests.push({
        url,
        method: init?.method ?? "GET",
        authorization: new Headers(init?.headers).get("authorization"),
      });
      if (url === `${baseUrl}repos/${repository}`) return json(metadata);
      if (url === `${baseUrl}repos/${repository}/ci/rules`) return json(branchRules);
      if (url === `${baseUrl}repos/${repository}/tag-rules`) return json(tagRules);
      if (url === `${baseUrl}repos/${repository}/releases?limit=100`)
        return json({ releases, next: null });
      if (url === `${baseUrl}repos/${repository}/commits/${sha}`) return json({ sha });
      return json({ error: "unexpected" }, 500);
    },
  });

  assert.equal(adapter.kind, "source");
  assert.equal(adapter.supported, true);
  assert.deepEqual(await adapter.readRepository(), { ok: true, value: metadata });
  assert.deepEqual(await adapter.readBranchRules(), { ok: true, value: branchRules });
  assert.deepEqual(await adapter.readTagRules(), { ok: true, value: tagRules });
  assert.deepEqual(await adapter.readReleases(), { ok: true, value: releases });
  assert.deepEqual(await adapter.commitExists(repository, sha), { ok: true, value: "exists" });

  assert.equal(requests.length, 5);
  assert.ok(requests.every((request) => request.method === "GET"));
  assert.ok(requests.every((request) => request.authorization === "Bearer fixture-secret-token"));
});

void test("Given no token, When the adapter reads a public repository, Then no authorization header is sent", async () => {
  let authorization: string | null = "unset";
  const adapter = createSourceForgePort({
    repository,
    baseUrl,
    fetch: async (_input, init) => {
      authorization = new Headers(init?.headers).get("authorization");
      return json(metadata);
    },
  });

  assert.deepEqual(await adapter.readRepository(), { ok: true, value: metadata });
  assert.equal(authorization, null);
});

void test("Given Source failures, When the adapter reads, Then failures stay typed and bounded", async () => {
  const responses = new Map<string, () => Response | Promise<Response>>([
    [`repos/${repository}`, () => json({ error: "denied" }, 401)],
    [`repos/${repository}/ci/rules`, () => json({ error: "denied" }, 403)],
    [`repos/${repository}/tag-rules`, () => json({ error: "missing" }, 404)],
    [`repos/${repository}/releases?limit=100`, () => new Response("not-json", { status: 200 })],
  ]);
  const adapter = createSourceForgePort({
    repository,
    token: "fixture-secret-token",
    baseUrl,
    fetch: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const path = url.slice(baseUrl.length);
      const reply = responses.get(path);
      assert.ok(reply, path);
      return reply();
    },
  });

  assert.deepEqual(await adapter.readRepository(), { ok: false, reason: "unauthenticated" });
  assert.deepEqual(await adapter.readBranchRules(), { ok: false, reason: "unauthenticated" });
  assert.deepEqual(await adapter.readTagRules(), { ok: false, reason: "unavailable" });
  assert.deepEqual(await adapter.readReleases(), { ok: false, reason: "unavailable" });
});

void test("Given transient failures, When the adapter reads, Then it retries and accepts malformed shapes for validation", async () => {
  const delays: number[] = [];
  let attempts = 0;
  const adapter = createSourceForgePort({
    repository,
    baseUrl,
    fetch: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/releases?limit=100")) {
        attempts++;
        if (attempts === 1)
          return new Response(null, { status: 503, headers: { "Retry-After": "1" } });
        return json({ unexpected: true });
      }
      throw new TypeError("network down");
    },
    pause: async (milliseconds) => {
      delays.push(milliseconds);
      return undefined;
    },
  });

  assert.deepEqual(await adapter.readReleases(), { ok: true, value: { unexpected: true } });
  assert.deepEqual(delays, [1000]);
  assert.deepEqual(await adapter.readRepository(), { ok: false, reason: "unavailable" });
});

const wrongCommitResponse = () => json({ sha: "b".repeat(40) });

void test("Given commit lookup outcomes, When commitExists runs, Then missing, wrong and malformed commits are distinct", async () => {
  let response: () => Response = wrongCommitResponse;
  const adapter = createSourceForgePort({
    repository,
    baseUrl,
    fetch: async () => response(),
  });

  assert.deepEqual(await adapter.commitExists(repository, sha), {
    ok: false,
    reason: "unavailable",
  });
  response = () => json({ error: "Commit not found" }, 404);
  assert.deepEqual(await adapter.commitExists(repository, sha), { ok: true, value: "missing" });
  response = () => json({ error: "denied" }, 403);
  assert.deepEqual(await adapter.commitExists(repository, sha), {
    ok: false,
    reason: "unauthenticated",
  });
  response = () => json({ sha });
  assert.deepEqual(await adapter.commitExists(repository, sha), { ok: true, value: "exists" });
  assert.deepEqual(await adapter.commitExists(repository, "not-a-sha"), {
    ok: false,
    reason: "unavailable",
  });
});

void test("Given commit tree outcomes, When commitTree runs, Then the provider tree is returned or the evidence stays unverifiable", async () => {
  const tree = "d".repeat(40);
  let response: () => Response = () => json({ sha, tree });
  const adapter = createSourceForgePort({
    repository,
    baseUrl,
    fetch: async () => response(),
  });

  assert.deepEqual(await adapter.commitTree(repository, sha), { ok: true, value: tree });
  response = () => json({ sha });
  assert.deepEqual(await adapter.commitTree(repository, sha), {
    ok: false,
    reason: "unavailable",
  });
  response = () => json({ sha, tree: "not-a-tree" });
  assert.deepEqual(await adapter.commitTree(repository, sha), {
    ok: false,
    reason: "unavailable",
  });
  response = () => json({ error: "denied" }, 403);
  assert.deepEqual(await adapter.commitTree(repository, sha), {
    ok: false,
    reason: "unauthenticated",
  });
  assert.deepEqual(await adapter.commitTree(repository, "not-a-sha"), {
    ok: false,
    reason: "unavailable",
  });
});

void test("Given invalid adapter configuration, When constructed, Then it rejects unsafe values without echoing secrets", () => {
  for (const base of [
    "http://source.example.test/api/v1/",
    "https://user:password@source.example.test/api/v1/",
    "https://source.example.test/api/v1/?query=1",
    "https://source.example.test/other/",
    "ftp://source.example.test/api/v1/",
  ])
    assert.throws(
      () => createSourceForgePort({ repository, token: "secret-token", baseUrl: base }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /secret-token/u);
        return true;
      },
      base,
    );
  for (const invalidRepository of ["", "acme", "acme/widget/extra", "../widget", "acme/widget\n"])
    assert.throws(() => createSourceForgePort({ repository: invalidRepository, baseUrl }));
  assert.doesNotThrow(() =>
    createSourceForgePort({ repository, baseUrl: "http://127.0.0.1:8080/api/v1" }),
  );
});
