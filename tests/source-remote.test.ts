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
  const reader = new SourceReader("acme/widget", "install", "fixture-app", {
    request: async (input, init) => {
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
    },
  });
  const results = await Promise.all([reader.pull(7), reader.pull(7)]);
  assert.deepEqual(
    results.map((pull) => pull.landing),
    [landing, landing],
  );
  assert.equal(mints, 2);
  assert.equal(reads, 3);
});

void test("Source accepts only one exact repository and the two required read actions", async () => {
  for (const [reason, scope] of [
    ["all repositories", { repos: "all" }],
    ["another repository", { repos: ["other/widget"] }],
    ["extra repository", { repos: ["acme/widget", "other/widget"] }],
    ["duplicate repository", { repos: ["acme/widget", "acme/widget"] }],
    ["repository as a scalar", { repos: "acme/widget" }],
    ["malformed repository element", { repos: [123] }],
    ["missing contents scope", { actions: ["pulls:read"] }],
    ["missing pulls scope", { actions: ["contents:read"] }],
    ["duplicate action", { actions: [...scopes, "pulls:read"] }],
    ["two copies of one action", { actions: ["pulls:read", "pulls:read"] }],
    ["content writes", { actions: [...scopes, "contents:write"] }],
    ["PR creation", { actions: [...scopes, "pulls:create"] }],
    ["PR merges", { actions: [...scopes, "pulls:merge"] }],
    ["unknown permission", { actions: [...scopes, "unknown:read"] }],
    ["malformed action element", { actions: ["pulls:read", { name: "contents:read" }] }],
    ["malformed action list", { actions: "pulls:read,contents:read" }],
  ] as const) {
    const reader = new SourceReader("acme/widget", "install", "fixture-app", {
      request: async (_input, init) => {
        assert.equal(init?.method, "POST", "rejected grants must never reach a repository read");
        return Response.json({ ...installation, ...scope });
      },
    });
    await assert.rejects(reader.pull(7), /does not match/u, reason);
  }
  assert.throws(() => mergedPull({ ...response, mergeCommitSha: null }, 7), /unsupported/u);
  assert.throws(() => mergedPull({ ...response, number: 8 }, 7), /unsupported/u);
});

void test("pilot proposal uses an absent-ref compare-and-set and reuses only its exact open pull", async () => {
  const repository = "lhajoosten/source-app-pilot";
  const installationId = "27ba623e-1f3a-43ad-881f-fed6f072e31b";
  const branch = "release/next";
  const ref = "refs/heads/" + branch;
  const refs = new Map([["refs/heads/main", parent]]);
  const title = "chore(release): prepare v0.1.0";
  const notes = "Reviewed notes";
  let created = false;
  let draft = true;
  let uploads = 0;
  const reader = new SourceReader(repository, installationId, "fixture-secret", {
    disposablePilot: { repository, installation: installationId },
    request: async (url, init) => {
      const path = new URL(url instanceof Request ? url.url : url).pathname;
      if (path.endsWith("/token"))
        return Response.json({
          ...installation,
          repos: [repository],
          actions: [...scopes, "contents:write", "pulls:create", "surfaces:write"],
        });
      if (path.endsWith("/source-app-pilot"))
        return Response.json({
          id: "11719152-f6ba-441b-b92a-0b72d1a4cce5",
          visibility: "private",
          defaultBranch: "main",
        });
      if (path.endsWith("/git/uploads")) {
        uploads++;
        return Response.json({ id: "fixture", partBytes: 1024 });
      }
      if (path.endsWith("/parts/1")) return Response.json({ n: 1, bytes: 1 });
      if (path.endsWith("/finish")) {
        assert.equal(
          init?.body,
          JSON.stringify({ parts: 1, updates: [{ ref, old: null, new: head }] }),
        );
        refs.set(ref, head);
        return Response.json({ refs: [{ ref, ok: true }] });
      }
      if (path.endsWith("/pulls") && init?.method === "POST") {
        assert.equal(created, false);
        assert.equal(
          init.body,
          JSON.stringify({
            base: "main",
            head: branch,
            title,
            body: notes,
            draft: true,
          }),
        );
        created = true;
        return Response.json({ number: 7 });
      }
      if (path.endsWith("/pulls")) {
        assert.equal(init?.method, "GET");
        return Response.json({ items: created ? [{ number: 7 }] : [], next: null });
      }
      assert.ok(path.endsWith("/pulls/7"));
      assert.equal(init?.method, "GET");
      return Response.json({
        number: 7,
        state: "open",
        draft,
        author: "rolling-release[app]",
        headRepo: repository,
        base: "main",
        head: branch,
        baseSha: parent,
        headSha: head,
        title,
        body: notes,
      });
    },
  });
  const propose = () =>
    reader.pilotProposal(
      { source: parent, head, title, notes, pack: new ArrayBuffer(1) },
      async () => refs,
    );
  assert.deepEqual(await propose(), { number: 7, branch, head, draft: true, created: true });
  assert.deepEqual(await propose(), { number: 7, branch, head, draft: true, created: false });
  draft = false;
  assert.deepEqual(await propose(), { number: 7, branch, head, draft: false, created: false });
  refs.set(ref, landing);
  await assert.rejects(propose(), /conflicts/u);
  assert.equal(uploads, 1);
});

void test("a shared picked pilot verifies the whole grant and binds every read to one repository", async () => {
  const repository = "acme/widget";
  let repos: unknown = [];
  let reads = 0;
  const reader = (pickedRepositories: string) =>
    new SourceReader(repository, "install", "fixture", {
      disposablePilot: { repository, installation: "install", pickedRepositories },
      request: async (url, options) => {
        if (options?.method === "POST") {
          assert.equal(url, "https://source.tanstack.com/api/v1/app/installs/install/token");
          return Response.json({
            ...installation,
            repos,
            actions: [...scopes, "contents:write", "pulls:create", "surfaces:write"],
          });
        }
        assert.equal(options?.method, "GET");
        assert.equal(url, "https://source.tanstack.com/api/v1/repos/acme/widget/pulls/7");
        reads++;
        return Response.json(response);
      },
    });
  for (const invalid of [
    "acme/second",
    "acme/widget,acme/WIDGET",
    "acme/widget,other/repo",
    "acme/widget,acme/..",
  ])
    assert.throws(() => reader(invalid), /repository/u);
  const remote = reader("acme/widget,acme/second");
  for (const invalid of [
    "all",
    [repository],
    [repository, repository],
    [repository, "other/second"],
    [repository, "acme/second", "acme/extra"],
  ]) {
    repos = invalid;
    await assert.rejects(remote.pull(7), /installation token/u);
  }
  assert.equal(reads, 0);
  repos = ["acme/second", repository];
  assert.equal((await remote.pull(7)).landing, landing);
  assert.equal(reads, 1);
});

void test("only the bound private pilot reads an exact deleted squash head", async () => {
  const repository = "lhajoosten/source-app-pilot";
  const approved = "27ba623e-1f3a-43ad-881f-fed6f072e31b";
  let json = { sha: head, tree: landing };
  let calls = 0;
  const reader = (id: string) =>
    new SourceReader(repository, id, "fixture", {
      disposablePilot: { repository, installation: id },
      request: async (url, init) => {
        calls++;
        if (init?.method === "POST") {
          assert.equal(
            url,
            "https://source.tanstack.com/api/v1/app/installs/" + approved + "/token",
          );
          return Response.json({
            ...installation,
            repos: [repository],
            actions: [...scopes, "contents:write", "pulls:create", "surfaces:write"],
          });
        }
        assert.equal(init?.method, "GET");
        assert.equal(init.redirect, "error");
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture");
        assert.equal(
          url,
          "https://source.tanstack.com/api/v1/repos/" + repository + "/commits/" + head,
        );
        return Response.json(json);
      },
    });
  const client = reader(approved);
  await assert.rejects(reader("other").pilotCommitTree(head), /approved Source pilot/u);
  await assert.rejects(client.pilotCommitTree("../main"), /approved Source pilot/u);
  assert.equal(calls, 0);
  assert.equal(await client.pilotCommitTree(head), landing);
  json = { sha: parent, tree: landing };
  await assert.rejects(client.pilotCommitTree(head), /exact PR head tree/u);
  json = { sha: head, tree: "main" };
  await assert.rejects(client.pilotCommitTree(head), /exact PR head tree/u);
  assert.equal(calls, 4);
});
