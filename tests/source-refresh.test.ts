import assert from "node:assert/strict";
import test from "node:test";
import { refreshDraft } from "../scripts/source-refresh.ts";
const old = {
  number: 342,
  source: "1".repeat(40),
  head: "2".repeat(40),
  tree: "3".repeat(40),
  digest: "prior",
  body: "old",
  title: "chore(release): v2.0.0",
};
const next = {
  ...old,
  source: "4".repeat(40),
  head: "5".repeat(40),
  tree: "6".repeat(40),
  digest: "next",
  body: "new",
};
function fixture() {
  const pull = {
    number: 342,
    author: "rolling-release[app]",
    headRepo: "lhajoosten/rolling-release",
    head: "release/next",
    base: "main",
    draft: true,
    state: "open",
    autoMerge: null,
    mergeQueue: null,
    locked: false,
    headSha: old.head,
    baseSha: next.source,
    title: old.title,
    body: old.body,
  };
  const writes: string[] = [];
  const state = { pull, main: next.source, ref: old.head };
  const port: Parameters<typeof refreshDraft>[2] = {
    read: async () => structuredClone(state),
    verify: async (p) =>
      [old, next].some(
        (entry) => entry.digest === p.digest && entry.head === p.head && entry.tree === p.tree,
      ),
    prepare: async () => async (body) => {
      writes.push("edit");
      pull.body = body;
    },
    push: async (lease, spec) => {
      const ref = "refs/heads/release/next";
      assert.equal(lease, "--force-with-lease=" + ref + ":" + old.head);
      assert.equal(spec, next.head + ":" + ref);
      writes.push("push");
      state.ref = pull.headSha = next.head;
    },
  };
  return { port, state, writes, run: () => refreshDraft(old, next, port) };
}
void test("refresh only the leased draft and replay without another write", async () => {
  const f = fixture();
  assert.equal(await f.run(), "refreshed");
  assert.equal(await f.run(), "existing");
  assert.deepEqual(f.writes, ["push", "edit"]);
});
void test("reject human edits, drift, other actors and missing conditional permission before push", async () => {
  for (const diff of [
    { author: "other" },
    { number: 343 },
    { draft: false },
    { body: "edit" },
    { title: "edit" },
    { baseSha: old.source },
    { headSha: next.head },
    { autoMerge: true },
  ]) {
    const f = fixture();
    Object.assign(f.state.pull, diff);
    await assert.rejects(f.run());
    assert.deepEqual(f.writes, []);
  }
  const f = fixture();
  f.port.prepare = async () => null;
  await assert.rejects(f.run());
  assert.deepEqual(f.writes, []);
  await assert.rejects(refreshDraft({ ...old, tree: next.tree }, next, f.port));
});
void test("reject raced metadata and stale main before push", async () => {
  for (const mutate of [
    (s: ReturnType<typeof fixture>["state"]) => {
      s.main = old.source;
    },
    (s: ReturnType<typeof fixture>["state"]) => {
      s.pull.body = "edit";
    },
  ]) {
    const f = fixture();
    f.port.prepare = async () => {
      mutate(f.state);
      return async () => {
        throw Error();
      };
    };
    await assert.rejects(f.run());
    assert.deepEqual(f.writes, []);
  }
});
void test("recover lost responses by exact reads only", async () => {
  const f = fixture();
  const push = f.port.push;
  f.port.push = async (...args) => {
    await push(...args);
    throw Error();
  };
  f.port.prepare = async () => async (body) => {
    f.state.pull.body = body;
    throw Error();
  };
  assert.equal(await f.run(), "refreshed");
  assert.deepEqual(f.writes, ["push"]);
});
