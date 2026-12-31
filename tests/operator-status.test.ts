import assert from "node:assert/strict";
import test from "node:test";
import { runCli } from "../src/cli/run.ts";
import { operatorStatus } from "../src/cli/status.ts";
import { proposalFixture, repository } from "./helpers/proposal-fixture.ts";

void test("[RR-040] Given a captured plan, when status is requested, then return only versioned operator evidence", async () => {
  const f = await proposalFixture({ versions: false });
  try {
    let stdout = "";
    const cli = (args: string[]) =>
      runCli(args, {
        stdout: (s) => {
          stdout += s;
        },
        stderr: assert.fail,
        env: { TSS_FORGE_URL: "private value" },
      });
    const args = [
      "plan",
      "--repository",
      repository,
      "--root",
      f.root,
      "--evidence",
      f.evidencePath,
    ];
    assert.equal(await cli([...args, "--json"]), 0);
    const plan = JSON.parse(stdout);
    stdout = "";
    assert.equal(await cli([...args, "--status-json"]), 0);
    const status = JSON.parse(stdout);
    assert.equal(status.schema, 1);
    assert.equal(status.result, "planned");
    assert.equal(status.planId, plan.digest);
    assert.equal(status.source, plan.source);
    assert.equal(status.base, plan.baseline.commitSha);
    assert.equal("notes" in status, false);
    for (const invalid of [
      ["plan", "--live", "--repository", repository],
      ["secret"],
      ["publish", "--token=secret"],
      ["image", "--help"],
    ]) {
      stdout = "";
      assert.equal(await cli([...invalid, "--status-json"]), 1);
      assert.equal(JSON.parse(stdout).result, "blocked");
      assert.doesNotMatch(stdout, /private|secret|Error:|stack/u);
    }
  } finally {
    await f.cleanup();
  }
});

void test("[RR-040] Given partial or completed outcomes, when reporting, then preserve verified stages and suppress provider details", () => {
  const targetOid = "a".repeat(64);
  for (const status of [
    "pending",
    "no-release",
    "ready",
    "retired",
    "ok",
    "image-verified",
    "image-uploaded",
    "archive-built",
    "proposed",
    "published",
  ]) {
    const result = operatorStatus(
      "image",
      {
        status,
        action: "existing",
        archive: { tag: "v1.2.3", targetOid },
        release: { id: "secret" },
        body: "secret",
      },
      0,
    );
    assert.equal(result.result, status);
    assert.equal(result.target, targetOid);
    assert.equal(result.tag, "v1.2.3");
    assert.equal(result.action, "existing");
    assert.doesNotMatch(JSON.stringify(result), /secret/u);
  }
  for (const code of [
    "FORGE_UNAVAILABLE",
    "SOURCE_STALE",
    "WRITE_DENIED",
    "RELEASE_CONFLICT",
    "INPUT_INVALID",
  ]) {
    const status = operatorStatus(
      "publish",
      {
        status: "blocked",
        blockers: [
          { code, details: { tag: { tag: "v1.2.3", commitSha: targetOid }, detail: "secret" } },
        ],
      },
      1,
    );
    assert.equal(status.code, code);
    assert.equal(status.retryable, code === "FORGE_UNAVAILABLE");
    assert.equal(status.tag, "v1.2.3");
    assert.equal(status.target, targetOid);
    assert.equal(status.verifiedTag, true);
    assert.doesNotMatch(JSON.stringify(status), /secret/u);
  }
});
