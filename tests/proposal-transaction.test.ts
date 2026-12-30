import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { isSafeProposalPath, observeLineEndings } from "../src/domain/proposal/transaction.ts";
import { blockedCode, proposalFixture, runProposal } from "./helpers/proposal-fixture.ts";

void test("[RR-013] Given a verified plan, When proposed, Then the exact tree is bound and replayed", async () => {
  const fixture = await proposalFixture();
  try {
    const before = fixture.git("status", "--porcelain");
    const first = await runProposal(fixture, "first");
    assert.equal(first.exitCode, 0, `${first.errors}\n${first.stdout}`);
    const result = JSON.parse(first.stdout);
    assert.equal(result.status, "proposed");
    assert.equal(result.manifest.source, fixture.source);
    assert.match(result.manifest.plan.digest, /^sha256:[a-f0-9]{64}$/u);
    assert.match(result.manifest.tree.oid, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
    assert.deepEqual(
      result.manifest.files.map((file: { path: string }) => file.path),
      [".rolling-release/review.json", "CHANGELOG.md", "package-lock.json", "package.json"],
    );
    assert.equal(result.manifest.tree.entries.length, result.manifest.inputs.length + 1);
    assert.match(result.digest, /^sha256:[a-f0-9]{64}$/u);
    assert.equal(result.manifest.publishImage, true);
    assert.match(await readFile(join(first.outputPath, "package.json"), "utf8"), /1\.3\.0/u);
    assert.match(await readFile(join(first.outputPath, "package-lock.json"), "utf8"), /1\.3\.0/u);
    assert.match(await readFile(join(first.outputPath, "CHANGELOG.md"), "utf8"), /v1\.3\.0/u);
    assert.equal(fixture.git("status", "--porcelain"), before);

    const second = await runProposal(fixture, "second");
    assert.equal(second.exitCode, 0, `${second.errors}\n${second.stdout}`);
    assert.equal(second.stdout, first.stdout);
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given an occupied output, When proposed, Then the conflict is explicit", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    await mkdir(join(fixture.outputParent, "occupied"));
    const result = await runProposal(fixture, "occupied");
    assert.equal(result.exitCode, 1);
    assert.equal(blockedCode(result), "OUTPUT_CONFLICT");
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given invalid evidence, When proposed, Then no output is produced", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const invalid = join(fixture.outputParent, "invalid-evidence.json");
    await writeFile(invalid, "not JSON\n", "utf8");
    const result = await runProposal(fixture, "invalid", invalid);
    assert.equal(result.exitCode, 1);
    const value = JSON.parse(result.stdout);
    assert.equal(value.status, "blocked");
    assert.equal(value.blockers[0].code, "PLAN_BLOCKED");
    assert.equal(value.blockers[0].details.planBlockers[0].code, "EVIDENCE_INVALID");
    await assert.rejects(readFile(join(result.outputPath, "CHANGELOG.md")));
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given divergent version inputs, When proposed, Then the whole update is rejected", async () => {
  const fixture = await proposalFixture({ divergent: true });
  try {
    const before = fixture.git("status", "--porcelain");
    const result = await runProposal(fixture, "divergent");
    assert.equal(result.exitCode, 1);
    assert.equal(blockedCode(result), "VERSION_DIVERGENT");
    await assert.rejects(readFile(join(result.outputPath, "package.json")));
    assert.equal(fixture.git("status", "--porcelain"), before);
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given a tracked symlink, When proposed, Then the unsafe tree is rejected", async () => {
  const fixture = await proposalFixture({ symlink: true });
  try {
    const result = await runProposal(fixture, "symlink");
    assert.equal(result.exitCode, 1);
    assert.equal(blockedCode(result), "INPUT_UNSAFE");
    await assert.rejects(readFile(join(result.outputPath, "package.json")));
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given a changelog-only repository, When proposed, Then no ecosystem validation is invented", async () => {
  const fixture = await proposalFixture({
    versions: false,
    config: '{"publishImage":false}\n',
  });
  try {
    const result = await runProposal(fixture, "changelog");
    assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
    const value = JSON.parse(result.stdout);
    assert.equal(value.status, "proposed");
    assert.deepEqual(value.manifest.scope, { node: null, python: null, cargo: null });
    assert.deepEqual(value.manifest.validation, []);
    assert.equal(value.manifest.publishImage, false);
    assert.deepEqual(
      value.manifest.files.map((file: { path: string }) => file.path),
      [".rolling-release/review.json", "CHANGELOG.md"],
    );
    assert.match(await readFile(join(result.outputPath, "CHANGELOG.md"), "utf8"), /v1\.3\.0/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given CRLF and executable inputs, When proposed, Then bytes and modes survive", async () => {
  const fixture = await proposalFixture({ crlf: true, executable: true });
  try {
    const result = await runProposal(fixture, "modes");
    assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
    const value = JSON.parse(result.stdout);
    const manifest = value.manifest.files.find(
      (file: { path: string }) => file.path === "package.json",
    );
    assert.equal(manifest.mode, "executable");
    assert.equal(manifest.lineEndings.input, "crlf");
    assert.equal(manifest.lineEndings.output, "crlf");
    assert.equal(
      value.manifest.tree.entries.find((entry: { path: string }) => entry.path === "tools/run.sh")
        .mode,
      "executable",
    );
    assert.equal((await stat(join(result.outputPath, "package.json"))).mode & 0o777, 0o755);
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given Git clean attributes, When proposed, Then the exact source bytes and tree are preserved", async () => {
  const fixture = await proposalFixture({ crlf: true, attributes: true });
  try {
    const result = await runProposal(fixture, "attributes");
    assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
    const value = JSON.parse(result.stdout);
    const manifest = value.manifest.files.find(
      (file: { path: string }) => file.path === "package.json",
    );
    assert.equal(manifest.lineEndings.input, "crlf");
    assert.equal(manifest.lineEndings.output, "crlf");
    assert.match(await readFile(join(result.outputPath, "package.json"), "utf8"), /\r\n/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given concurrent proposals for one output, When invoked, Then exactly one completes", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const [first, second] = await Promise.all([
      runProposal(fixture, "shared"),
      runProposal(fixture, "shared"),
    ]);
    const outcomes = [first, second];
    assert.equal(outcomes.filter((result) => result.exitCode === 0).length, 1);
    assert.equal(outcomes.filter((result) => result.exitCode === 1).length, 1);
    const failure = outcomes.find((result) => result.exitCode === 1);
    assert.ok(failure !== undefined);
    assert.equal(blockedCode(failure), "OUTPUT_CONFLICT");
    assert.match(await readFile(join(first.outputPath, "CHANGELOG.md"), "utf8"), /v1\.3\.0/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given a SHA-256 repository, When proposed, Then the complete tree uses native object IDs", async () => {
  const fixture = await proposalFixture({ versions: false, objectFormat: "sha256" });
  try {
    const result = await runProposal(fixture, "sha256");
    assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
    const value = JSON.parse(result.stdout);
    assert.equal(value.status, "proposed");
    assert.equal(value.manifest.objectFormat, "sha256");
    assert.match(value.manifest.source, /^[a-f0-9]{64}$/u);
    assert.match(value.manifest.tree.oid, /^[a-f0-9]{64}$/u);
    assert.ok(value.manifest.tree.entries.length > 0);
    for (const oid of value.manifest.tree.entries.map((entry: { oid: string }) => entry.oid))
      assert.match(oid, /^[a-f0-9]{64}$/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-013] Given unsafe paths and line-ending variants, When inspected, Then they fail closed", () => {
  for (const path of [
    "../escape",
    "/absolute",
    "dir/../escape",
    "dir//file",
    "dir/.git/config",
    "dir\\file",
    "dir/",
  ]) {
    assert.equal(isSafeProposalPath(path), false, path);
  }
  assert.equal(isSafeProposalPath("dir/file.txt"), true);
  assert.equal(observeLineEndings("plain"), "none");
  assert.equal(observeLineEndings("one\ntwo\n"), "lf");
  assert.equal(observeLineEndings("one\r\ntwo\r\n"), "crlf");
  assert.equal(observeLineEndings("one\r\ntwo\n"), "mixed");
});
