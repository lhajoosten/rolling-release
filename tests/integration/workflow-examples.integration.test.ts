import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isNode, parseDocument } from "yaml";
import { proposalFixture, repository } from "../helpers/proposal-fixture.ts";

function nodeValue(value: unknown): unknown {
  assert.ok(isNode(value));
  return value.toJSON();
}

function example(name: string) {
  const url = new URL("../../examples/integrations/" + name, import.meta.url);
  const doc = parseDocument(readFileSync(url, "utf8"));
  assert.deepEqual(doc.errors, []);
  return doc;
}

void test("Manual workflow examples grant read-only access and use the same preview helper", () => {
  const github = example("github-actions.yml");
  const azure = example("azure-pipelines.yml");
  assert.deepEqual(nodeValue(github.getIn(["permissions"], true)), {
    contents: "read",
    "pull-requests": "read",
  });
  assert.deepEqual(nodeValue(github.getIn(["on"], true)), { workflow_dispatch: null });
  assert.equal(
    github.getIn(["jobs", "plan", "steps", 2, "run"]),
    "bash examples/integrations/plan.sh",
  );
  assert.equal(azure.get("trigger"), "none");
  assert.equal(azure.get("pr"), "none");
  assert.equal(azure.getIn(["steps", 0, "persistCredentials"]), false);
  assert.match(String(azure.getIn(["steps", 2, "bash"])), /examples\/integrations\/plan\.sh/u);
});

void test("The offline Job arguments run against exact Git evidence without credentials or writes", async () => {
  const job = example("kubernetes-job.yml");
  const pod = ["spec", "template", "spec"];
  assert.equal(job.getIn([...pod, "automountServiceAccountToken"]), false);
  assert.equal(job.getIn([...pod, "containers", 0, "volumeMounts", 0, "readOnly"]), true);
  const raw: unknown = nodeValue(job.getIn([...pod, "containers", 0, "args"], true));
  assert.ok(Array.isArray(raw));
  const fixture = await proposalFixture({ versions: false });
  try {
    const before = fixture.git("status", "--porcelain");
    const args = raw.map((value: unknown) => {
      assert.equal(typeof value, "string");
      if (value === "/input/repo") return fixture.root;
      if (value === "/input/evidence.json") return fixture.evidencePath;
      if (value === "lhajoosten/rolling-release") return repository;
      return String(value);
    });
    const cli =
      process.env.RR_TEST_PACKED_CLI ??
      fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));
    const output = execFileSync(process.execPath, [cli, ...args], {
      env: { PATH: process.env.PATH },
      cwd: fixture.root,
      encoding: "utf8",
      timeout: 30000,
    });
    const status: unknown = JSON.parse(output);
    assert.ok(status && typeof status === "object" && "result" in status);
    assert.equal(status.result, "planned");
    assert.equal(fixture.git("status", "--porcelain"), before);
    assert.equal(fixture.git("rev-parse", "HEAD"), fixture.source);
  } finally {
    await fixture.cleanup();
  }
});
