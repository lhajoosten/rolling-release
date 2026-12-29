import assert from "node:assert/strict";
import test from "node:test";
import { requireSourceJob, verifySourceJobRepository } from "../src/source/job-context.ts";

const head = "a".repeat(40);
const good = {
  TSS_FORGE_URL: "http://fixture-runner-proxy.invalid/api/v1",
  ROLLING_RELEASE_SOURCE_CONTEXT_FORGE: "http://fixture-runner-proxy.invalid/api/v1",
  TSS_REPO: "lhajoosten/source-app-pilot",
  TSS_TOKEN: "fixture-job-credential",
  TANSTACK_SOURCE_JOB_ID: "job-1",
  TANSTACK_SOURCE_REF: "main",
  TANSTACK_SOURCE_SHA: head,
  ROLLING_RELEASE_SOURCE_PROTECTED_JOB: "true",
  ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "protected",
  ROLLING_RELEASE_SOURCE_CONTEXT_EVENT: "push",
  ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/main",
  ROLLING_RELEASE_SOURCE_CONTEXT_HEAD: head,
};

void test("Source preflight identifies each rejected predicate without printing credentials", () => {
  requireSourceJob(good, head);
  assert.throws(() => requireSourceJob(good, "b".repeat(40)), /checkout equals Source event SHA/u);
  for (const [key, value, message] of [
    [
      "TSS_FORGE_URL",
      "https://wrong.invalid/api/v1",
      "Source workflow forge base differs from runner",
    ],
    ["ROLLING_RELEASE_SOURCE_CONTEXT_FORGE", "", "Source workflow forge base absent from context"],
    ["TSS_REPO", "wrong/repo", "exact protected Source repository"],
    ["TSS_TOKEN", "", "Source run credential present"],
    ["TSS_TOKEN", "tsi_test_secret", "run credential is not a personal or app token"],
    ["TANSTACK_SOURCE_JOB_ID", "", "Source job ID present"],
    ["ROLLING_RELEASE_SOURCE_CONTEXT_REF", "refs/tags/v0.1.0", "Source protected main ref"],
    ["ROLLING_RELEASE_SOURCE_CONTEXT_TRUST", "local", "Source protected workflow context"],
    [
      "ROLLING_RELEASE_SOURCE_CONTEXT_HEAD",
      "b".repeat(40),
      "workflow context head equals Source job SHA",
    ],
    ["ROLLING_RELEASE_SOURCE_PROTECTED_JOB", "", "protected workflow invocation flag"],
    ["ROLLING_RELEASE_SOURCE_APP_SECRET", "test_secret", "app secret absent"],
  ]) {
    assert.throws(() => requireSourceJob({ ...good, [key ?? ""]: value }, head), {
      message: "Source protected job preflight failed: " + message,
    });
  }
});

void test("the protected publisher sends its placeholder only to the runtime forge routes with redirects disabled", async () => {
  const calls: [string, string | undefined][] = [];
  const repository = {
    id: "11719152-f6ba-441b-b92a-0b72d1a4cce5",
    visibility: "private",
    defaultBranch: "main",
  };
  const job = requireSourceJob(good, head, async (url, options) => {
    const path = url instanceof Request ? url.url : String(url);
    calls.push([path, options?.method]);
    assert.equal(options?.redirect, "error");
    assert.equal(new Headers(options?.headers).get("authorization"), "Bearer " + good.TSS_TOKEN);
    if (path.endsWith("/ci/rules"))
      return new Response(null, {
        status: 302,
        headers: { location: "https://source.tanstack.com" },
      });
    return Response.json(repository);
  });
  verifySourceJobRepository(await job.read(""));
  assert.throws(
    () => verifySourceJobRepository({ ...repository, id: "wrong-repository" }),
    /does not match/u,
  );
  await assert.rejects(job.read("/ci/rules"), /HTTP 302/u);
  await job.read("/tag-rules");
  await job.read("/releases/tags/v0.1.0");
  await job.publish({ tag: "v0.1.0", name: "v0.1.0", body: "notes", draft: false });
  const base = good.TSS_FORGE_URL + "/repos/" + good.TSS_REPO;
  assert.deepEqual(calls, [
    [base, "GET"],
    [base + "/ci/rules", "GET"],
    [base + "/tag-rules", "GET"],
    [base + "/releases/tags/v0.1.0", "GET"],
    [base + "/releases", "POST"],
  ]);
});

const noFetch: typeof fetch = () => assert.fail("must not send the credential");

void test("an override or malformed runtime forge base cannot dispatch a request", () => {
  for (const base of [
    "http://source.tanstack.com/api/v1",
    "https://forge.invalid@wrong.invalid/api/v1",
    "https://forge.invalid/api/v1?destination=wrong",
    "https://forge.invalid/api/v1/../../other",
    "//wrong.invalid/api/v1",
  ]) {
    assert.throws(
      () =>
        requireSourceJob(
          {
            ...good,
            TSS_FORGE_URL: base,
            ROLLING_RELEASE_SOURCE_CONTEXT_FORGE: base,
          },
          head,
          noFetch,
        ),
      /Source workflow forge base/u,
    );
  }
  assert.throws(
    () =>
      requireSourceJob(
        {
          ...good,
          TSS_FORGE_URL: "https://source.tanstack.com/api/v1",
        },
        head,
        noFetch,
      ),
    /Source workflow forge base/u,
  );
});

void test("protected jobs must opt in to the exact Rolling Release repository", async () => {
  const self = { ...good, TSS_REPO: "lhajoosten/rolling-release" };
  assert.throws(() => requireSourceJob(self, head, noFetch), /exact protected Source repository/u);
  const meta = {
    id: "d980dbb9-ab0a-4bab-a390-280d782b5072",
    visibility: "public",
    defaultBranch: "main",
  };
  const job = requireSourceJob(
    { ...self, ROLLING_RELEASE_SOURCE_SELF_CONSUMER: "true" },
    head,
    async (url) => {
      assert.equal(url, good.TSS_FORGE_URL + "/repos/" + self.TSS_REPO);
      return Response.json(meta);
    },
  );
  assert.equal(job.repository, self.TSS_REPO);
  verifySourceJobRepository(await job.read(""), self.TSS_REPO);
  assert.throws(() => verifySourceJobRepository(meta), /does not match/u);
});

void test("only the protected self-consumer can create a draft via the runtime forge", async () => {
  const title = "chore(release): prepare v1.3.0";
  const notes = "Exact generated notes";
  assert.throws(
    () => requireSourceJob(good, head, noFetch).createDraft(title, notes),
    /Invalid protected Source proposal/u,
  );
  const job = requireSourceJob(
    {
      ...good,
      TSS_REPO: "lhajoosten/rolling-release",
      ROLLING_RELEASE_SOURCE_SELF_CONSUMER: "true",
    },
    head,
    async (url, options) => {
      assert.equal(url, good.TSS_FORGE_URL + "/repos/lhajoosten/rolling-release/pulls");
      assert.equal(options?.method, "POST");
      assert.equal(options?.redirect, "error");
      assert.equal(new Headers(options?.headers).get("authorization"), "Bearer " + good.TSS_TOKEN);
      assert.ok(typeof options?.body === "string");
      assert.deepEqual(JSON.parse(options?.body), {
        title,
        body: notes,
        base: "main",
        head: "release/next",
        draft: true,
      });
      return Response.json({ number: 10 }, { status: 201 });
    },
  );
  assert.throws(() => job.createDraft("arbitrary", notes), /Invalid protected Source proposal/u);
  assert.deepEqual(await job.createDraft(title, notes), { number: 10 });
});

void test("a transient Source error cannot replay a publication or draft write", async () => {
  const env = {
    ...good,
    TSS_REPO: "lhajoosten/rolling-release",
    ROLLING_RELEASE_SOURCE_SELF_CONSUMER: "true",
  };
  let calls = 0;
  const job = requireSourceJob(env, head, async (_url, options) => {
    assert.equal(options?.method, "POST");
    calls++;
    return new Response(null, { status: 503 });
  });
  await assert.rejects(job.createDraft("chore(release): prepare v1.3.0", "Notes"), /503/u);
  assert.equal(calls, 1);
  await assert.rejects(
    job.publish({ tag: "v1.3.0", name: "v1.3.0", body: "Notes", draft: false }),
    /503/u,
  );
  assert.equal(calls, 2);
});
