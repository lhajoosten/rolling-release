import { assertPackageVersion } from "./helpers/package-version.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runCli } from "../src/cli/run.ts";
import {
  fixtureRepository,
  fixtureSourceServer,
  repository,
  sourceEnvironment,
} from "./helpers/cli-fixture.ts";

void test("help and version are available without a repository", async () => {
  const output: string[] = [];
  const errors: string[] = [];
  const runtime = {
    stdout: (text: string) => output.push(text),
    stderr: (text: string) => errors.push(text),
    env: {},
  };

  assert.equal(await runCli(["--help"], runtime), 0);
  assert.match(output.join(""), /doctor/u);
  output.length = 0;
  assert.equal(await runCli(["doctor", "--help"], runtime), 0);
  assert.match(output.join(""), /--json/u);
  output.length = 0;
  assert.equal(await runCli(["--version"], runtime), 0);
  assertPackageVersion(output.join(""));
  assert.deepEqual(errors, []);
});

void test("unknown commands and malformed options fail with safe messages", async () => {
  const errors: string[] = [];
  const runtime = {
    stdout: () => {},
    stderr: (text: string) => errors.push(text),
    env: {},
  };

  assert.equal(await runCli(["not-a-command"], runtime), 1);
  assert.match(errors.join(""), /Unknown command: not-a-command/u);
  errors.length = 0;
  assert.equal(await runCli(["doctor", "--unknown"], runtime), 1);
  assert.match(errors.join(""), /Unknown doctor option/u);
  errors.length = 0;
  assert.equal(await runCli(["doctor", "--root"], runtime), 1);
  assert.match(errors.join(""), /--root requires a path/u);
});

void test("plan live options fail safely without reading Git or Source", async () => {
  const output: string[] = [];
  const errors: string[] = [];
  const runtime = {
    stdout: (text: string) => output.push(text),
    stderr: (text: string) => errors.push(text),
    env: {},
  };

  assert.equal(await runCli(["plan", "--live", "--help"], runtime), 0);
  assert.match(output.join(""), /--live/u);
  output.length = 0;
  errors.length = 0;

  assert.equal(
    await runCli(
      ["plan", "--live", "--evidence", "evidence.json", "--repository", repository],
      runtime,
    ),
    1,
  );
  assert.match(errors.join(""), /mutually exclusive/u);
  errors.length = 0;

  assert.equal(await runCli(["plan", "--repository", repository], runtime), 1);
  assert.match(errors.join(""), /Evidence is required/u);
});

void test("Given a ready repository, When doctor runs through the CLI, Then it reports OK, stays read-only and exits zero", async () => {
  const fixture = await fixtureRepository();
  const server = await fixtureSourceServer();
  try {
    const output: string[] = [];
    const errors: string[] = [];
    const runtime = {
      cwd: fixture.root,
      env: sourceEnvironment(server.baseUrl, fixture.headSha),
      stdout: (text: string) => output.push(text),
      stderr: (text: string) => errors.push(text),
    };
    const before = fixture.git("status", "--porcelain");

    const exitCode = await runCli(["doctor", "--json"], runtime);

    assert.equal(exitCode, 0, errors.join(""));
    const report = JSON.parse(output.join(""));
    assert.equal(report.ok, true);
    assert.equal(report.mode, "read-only");
    assert.equal(report.repository, repository);
    assert.deepEqual(report.blockers, []);
    assert.equal(report.baseline.reference, "v0.1.0");
    assert.equal(report.ciIdentity.verified, true);
    assert.equal(report.pin.status, "reachable");
    assert.equal(fixture.git("status", "--porcelain"), before);
    assert.equal(
      server.requests.some((request) => request.method !== "GET"),
      false,
    );
    assert.equal(
      server.requests.every((request) => request.authorization === "Bearer fixture-token"),
      true,
    );
  } finally {
    await server.close();
    await fixture.cleanup();
  }
});

void test("Given a migration blocker, When doctor runs, Then it exits nonzero with a human report and JSON blockers", async () => {
  const fixture = await fixtureRepository();
  const server = await fixtureSourceServer();
  try {
    await writeFile(
      join(fixture.root, ".rolling-release", "review.json"),
      '{"schema":1,"legacy":true}\n',
    );
    const output: string[] = [];
    const runtime = {
      cwd: fixture.root,
      env: sourceEnvironment(server.baseUrl, fixture.headSha),
      stdout: (text: string) => output.push(text),
      stderr: () => {},
    };

    const exitCode = await runCli(["doctor"], runtime);

    assert.equal(exitCode, 1);
    assert.match(output.join(""), /BLOCKED/u);
    assert.match(output.join(""), /LEGACY_REVIEW_PRESENT/u);
    assert.match(output.join(""), /Legacy review/u);
  } finally {
    await server.close();
    await fixture.cleanup();
  }
});

void test("Given a symlinked configuration, When doctor runs with JSON, Then it returns a structured blocker", async () => {
  const fixture = await fixtureRepository();
  const server = await fixtureSourceServer();
  try {
    const config = join(fixture.root, ".rolling-release", "config.json");
    await rm(config);
    await symlink(join(fixture.root, "package.json"), config);
    const output: string[] = [];
    const exitCode = await runCli(["doctor", "--json"], {
      cwd: fixture.root,
      env: sourceEnvironment(server.baseUrl, fixture.headSha),
      stdout: (text) => output.push(text),
      stderr: () => {},
    });

    assert.equal(exitCode, 1);
    const report = JSON.parse(output.join(""));
    assert.equal(report.ok, false);
    assert.deepEqual(
      report.blockers.map((blocker: { code: string }) => blocker.code),
      ["WORKSPACE_EVIDENCE_INVALID"],
    );
  } finally {
    await server.close();
    await fixture.cleanup();
  }
});

void test("Given no repository can be resolved, When doctor runs, Then it reports a safe error", async () => {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-no-repo-"));
  const errors: string[] = [];
  try {
    const exitCode = await runCli(["doctor"], {
      cwd: root,
      env: {},
      stdout: () => {},
      stderr: (text: string) => errors.push(text),
    });
    assert.equal(exitCode, 1);
    assert.match(errors.join(""), /Repository is required/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
