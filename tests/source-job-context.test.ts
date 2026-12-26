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
    ["TSS_REPO", "wrong/repo", "exact pilot repository"],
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
  await assert.rejects(
    job.read("/ci/runs/../../../malformed"),
    /Invalid Source protected repository route/u,
  );
  await job.read("/tag-rules");
  await job.read("/pulls/8/checks");
  await job.read("/pulls/8");
  await job.read("/ci/runs/d67fe80d-8f2e-95ce-0337-67580ff63678");
  await job.read("/releases/tags/v0.1.0");
  await job.publish({ tag: "v0.1.0", name: "v0.1.0", body: "notes", draft: false });
  const base = good.TSS_FORGE_URL + "/repos/" + good.TSS_REPO;
  assert.deepEqual(calls, [
    [base, "GET"],
    [base + "/ci/rules", "GET"],
    [base + "/tag-rules", "GET"],
    [base + "/pulls/8/checks", "GET"],
    [base + "/pulls/8", "GET"],
    [base + "/ci/runs/d67fe80d-8f2e-95ce-0337-67580ff63678", "GET"],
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
