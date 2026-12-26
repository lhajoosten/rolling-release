import assert from "node:assert/strict";
import test from "node:test";
import { requireSourceJob, verifySourceJobRepository } from "../src/source/job-context.ts";

void test("Source preflight identifies each rejected predicate without printing credentials", () => {
  const head = "a".repeat(40);
  const good = {
    TSS_FORGE_URL: "https://fixture-runner-proxy.invalid/api/v1",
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
  requireSourceJob(good, head);
  assert.throws(() => requireSourceJob(good, "b".repeat(40)), /checkout equals Source event SHA/u);
  for (const [key, value, message] of [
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

void test("the protected repository probe uses only the fixed HTTPS endpoint and never follows redirects", async () => {
  const calls: string[] = [];
  const verify = (status: number, id = "11719152-f6ba-441b-b92a-0b72d1a4cce5") =>
    verifySourceJobRepository("fixture-job-credential", async (url, options) => {
      const path = url instanceof Request ? url.url : String(url);
      calls.push(path);
      assert.equal(options?.redirect, "error");
      assert.equal(options?.method, "GET");
      return Response.json(
        { id, visibility: "private", defaultBranch: "main" },
        {
          status,
          headers: { location: "https://wrong.invalid" },
        },
      );
    });
  await verify(200);
  await assert.rejects(verify(302), /repository read rejected/u);
  await assert.rejects(verify(200, "wrong-repository"), /does not match/u);
  assert.deepEqual(
    calls,
    Array<string>(3).fill("https://source.tanstack.com/api/v1/repos/lhajoosten/source-app-pilot"),
  );
});
