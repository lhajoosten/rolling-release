import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import {
  verifyForge,
  openPreview,
  readPreview,
  type SourcePreviewPort,
} from "../scripts/source-draft.ts";

const repo = "example/project";
const head = "a".repeat(40),
  base = "b".repeat(40),
  tree = "c".repeat(40);
const raw = JSON.stringify({
  status: "proposed",
  pullRequestBody: "## v1.2.3...v1.3.0\n\nReviewed notes\n",
  digest: "sha256:" + "d".repeat(64),
  manifest: {
    repository: repo,
    provider: "source",
    releaseBranch: "main",
    objectFormat: "sha1",
    head,
    source: base,
    tree: { oid: tree },
    plan: { version: "1.3.0" },
  },
});
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const proposal = () => readPreview(raw, digest(raw), repo);

function fixture() {
  const state = {
    posts: 0,
    rows: [] as number[],
    base,
    head,
    tree,
    corrupt: {},
    closed: false,
    partial: false,
    lose: false,
    approved: true,
    advance: false,
  };
  const port: SourcePreviewPort = {
    refs: async () => ({ main: state.base, preview: state.head }),
    get: async (path) => {
      if (path === "/ci/rules")
        return ["main", "rr-preview/next"].map((pattern) => ({
          pattern,
          requirePull: true,
          requireUpToDate: true,
          dismissStaleApprovals: true,
          requiredApprovals: state.approved ? 1 : 0,
        }));
      if (path === "/commits/" + head) return { sha: head, tree: state.tree, parents: [base] };
      if (path === "/pulls/4")
        return {
          number: 4,
          head: "rr-preview/next",
          base: "main",
          headSha: head,
          baseSha: base,
          headRepo: repo,
          state: "open",
          draft: true,
          author: "tanstack-source",
          by: "tanstack-source",
          autoMerge: null,
          mergeQueue: null,
          title: "chore(release): v1.3.0",
          body: proposal().body,
          ...state.corrupt,
        };
      assert.match(path, /^\/pulls\?state=(?:open|closed)&head=rr-preview%2Fnext$/u);
      const rows = path.includes("closed") === state.closed ? state.rows : [];
      return {
        items: rows.map((number) => ({ number, head: "rr-preview/next" })),
        next: state.partial ? "more" : null,
      };
    },
    create: async (payload) => {
      state.posts++;
      assert.deepEqual(payload, {
        head: "rr-preview/next",
        base: "main",
        title: "chore(release): v1.3.0",
        body: proposal().body,
        draft: true,
      });
      state.rows = [4];
      if (state.advance) state.base = tree;
      if (state.lose) throw Error("lost");
      return { number: 4 };
    },
  };
  return { port, state };
}
void test("one inert draft survives replay and a lost create response", async () => {
  for (const lose of [true, false]) {
    const { port, state } = fixture();
    state.lose = lose;
    assert.equal(await openPreview(proposal(), port), 4);
    assert.equal(await openPreview(proposal(), port), 4);
    assert.equal(state.posts, 1);
  }
});
void test("an independent pin binds the entire generated output, provider and repository", () => {
  assert.throws(() => readPreview(raw + " ", digest(raw), repo));
  assert.throws(() => readPreview(raw, digest(raw), "wrong/repo"));
  for (const bad of [
    raw.replace("source", "github"),
    raw.replace(head, "abc"),
    raw.replace("Reviewed notes", "a".repeat(4001)),
  ]) {
    assert.throws(() => readPreview(bad, digest(bad), repo));
  }
});
void test("stale inputs, collisions and unprotected refs prevent a write", async () => {
  for (const bad of [
    { base: tree },
    { tree: base },
    { head: tree },
    { rows: [4, 5] },
    { closed: true, rows: [4] },
    { partial: true },
    { approved: false },
  ]) {
    const { port, state } = fixture();
    Object.assign(state, bad);
    await assert.rejects(openPreview(proposal(), port));
    assert.equal(state.posts, 0);
  }
});
void test("never adopt an edited, foreign, ready or queued PR", async () => {
  for (const corrupt of [
    { author: "someone" },
    { by: "someone" },
    { headSha: base },
    { baseSha: head },
    { headRepo: "fork/project" },
    { body: "edited" },
    { title: "wrong" },
    { draft: false },
    { autoMerge: {} },
    { mergeQueue: {} },
  ]) {
    const { port, state } = fixture();
    state.rows = [4];
    state.corrupt = corrupt;
    await assert.rejects(openPreview(proposal(), port));
    assert.equal(state.posts, 0);
  }
});
void test("a racing base advance or an uncertain response cannot cause a second create", async () => {
  const { port, state } = fixture();
  state.advance = true;
  await assert.rejects(openPreview(proposal(), port));
  await assert.rejects(openPreview(proposal(), port));
  assert.equal(state.posts, 1);
  const unknown = fixture();
  await assert.rejects(
    openPreview(proposal(), {
      ...unknown.port,
      create: async () => {
        throw Error("unknown");
      },
    }),
  );
});
void test("reject missing main approval requirements and incomplete list items", async () => {
  for (const incomplete of [true, false]) {
    const { port, state } = fixture();
    const read = port.get.bind(port);
    port.get = async (path) => {
      if (incomplete && path.startsWith("/pulls?")) return { items: [{ number: 4 }], next: null };
      if (!incomplete && path === "/ci/rules")
        return ["main", "rr-preview/next"].map((pattern) => ({
          pattern,
          requirePull: true,
          requireUpToDate: true,
          dismissStaleApprovals: true,
          requiredApprovals: pattern === "main" ? 0 : 1,
        }));
      return read(path);
    };
    await assert.rejects(openPreview(proposal(), port), incomplete ? /PARTIAL/u : /MUTABLE/u);
    assert.equal(state.posts, 0);
  }
});
void test("use the protected job's exact forge route without redirects or user-provided paths", () => {
  const endpoint = "https://source.tanstack.com/api/v1";
  verifyForge(endpoint, endpoint);
  const internal = "http://runner.internal:8080/api/v1/";
  verifyForge(internal, internal);
  assert.throws(() => verifyForge(endpoint, internal));
  assert.throws(() => verifyForge(internal, undefined));
  for (const route of [
    "http://source.tanstack.com/api/v1",
    "http://source.tanstack.com./api/v1",
    endpoint + "?q=a",
    endpoint + "/repos",
    "https://example@source.tanstack.com/api/v1",
    endpoint + "#fragment",
  ])
    assert.throws(() => verifyForge(route, route));
});
