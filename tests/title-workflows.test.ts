import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDocument } from "yaml";

function workflow(path: string) {
  const doc = parseDocument(readFileSync(new URL("../.github/" + path, import.meta.url), "utf8"));
  assert.deepEqual(doc.errors, []);
  return doc;
}

void test("correction runs only from trusted code in the existing title checks", () => {
  for (const [file, job, ref] of [
    ["pr-title.yml", "validate", "${{ job.workflow_sha }}"],
    ["pr-metadata.yml", "metadata", "${{ github.event.pull_request.base.sha }}"],
  ]) {
    const doc = workflow("workflows/" + file);
    assert.equal(doc.getIn(["permissions", "pull-requests"]), "read");
    const steps = ["jobs", job, "steps"];
    assert.equal(doc.getIn([...steps, 0, "with", "ref"]), ref);
    const correction = job === "validate" ? 3 : 4;
    assert.equal(doc.getIn([...steps, correction, "uses"]), "./.github/actions/correct-pr-title");
    const guard = String(doc.getIn([...steps, correction, "if"]));
    assert.match(guard, /head\.repo\.full_name == github\.repository/u);
    assert.match(guard, /github\.actor != 'dependabot\[bot\]'/u);
    assert.match(String(doc.getIn([...steps, correction + 1, "run"])), /check[-:]pr-title/u);
  }
  const consumer = workflow("workflows/pr-title.yml");
  assert.equal(
    consumer.getIn(["on", "workflow_call", "secrets", "app-private-key", "required"]),
    false,
  );
  assert.equal(
    consumer.getIn(["jobs", "validate", "steps", 2, "with", "ref"]),
    "${{ github.event.pull_request.base.sha }}",
  );
});

void test("mint only a PR token after planning and keep it out of the validator", () => {
  const doc = workflow("actions/correct-pr-title/action.yml");
  const steps = ["runs", "steps"];
  assert.equal(doc.getIn([...steps, 0, "env", "GITHUB_TOKEN"]), "${{ github.token }}");
  assert.equal(doc.getIn([...steps, 1, "if"]), "steps.plan.outputs.correction != ''");
  assert.equal(doc.getIn([...steps, 1, "with", "permission-pull-requests"]), "write");
  assert.equal(doc.hasIn([...steps, 1, "with", "permission-contents"]), false);
  assert.equal(doc.getIn([...steps, 2, "env", "APP_TOKEN"]), "${{ steps.app.outputs.token }}");
  assert.equal(doc.getIn([...steps, 2, "run"]), "node scripts/correct-pr-title.ts apply");
});
