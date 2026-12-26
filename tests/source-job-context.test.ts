import assert from "node:assert/strict";
import test from "node:test";
import { requireSourceJob } from "../src/source/job-context.ts";

void test("Source preflight identifies each rejected predicate without printing credentials", () => {
  const head = "a".repeat(40);
  const good = {
    TSS_FORGE_URL: "https://source.tanstack.com/api/v1",
    TSS_REPO: "lhajoosten/source-app-pilot",
    TSS_TOKEN: "fixture-job-credential",
    TANSTACK_SOURCE_JOB_ID: "job-1",
    TANSTACK_SOURCE_REF: "refs/heads/main",
    TANSTACK_SOURCE_SHA: head,
    ROLLING_RELEASE_SOURCE_PROTECTED_JOB: "true",
  };
  requireSourceJob(good, head);
  for (const [key, value, message] of [
    ["TSS_FORGE_URL", "https://wrong.invalid", "canonical Source REST origin"],
    ["TSS_REPO", "wrong/repo", "exact pilot repository"],
    ["TSS_TOKEN", "", "Source run credential present"],
    ["TSS_TOKEN", "tsi_test_secret", "run credential is not a personal or app token"],
    ["TANSTACK_SOURCE_JOB_ID", "", "Source job ID present"],
    ["TANSTACK_SOURCE_REF", "refs/tags/v0.1.0", "Source protected main ref"],
    ["ROLLING_RELEASE_SOURCE_PROTECTED_JOB", "", "protected workflow invocation flag"],
    ["ROLLING_RELEASE_SOURCE_APP_SECRET", "test_secret", "app secret absent"],
    ["TANSTACK_SOURCE_SHA", "b".repeat(40), "checkout equals Source event SHA"],
  ]) {
    assert.throws(() => requireSourceJob({ ...good, [key ?? ""]: value }, head), {
      message: "Source protected job preflight failed: " + message,
    });
  }
});
