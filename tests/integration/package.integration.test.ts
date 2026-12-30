import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  fixtureRepository,
  fixtureSourceServer,
  repository,
  sourceEnvironment,
} from "../helpers/cli-fixture.ts";

const exec = promisify(execFile);
const builtCli = fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));

interface BuiltResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface ExecError extends Error {
  readonly code?: number | string;
  readonly stdout?: string;
  readonly stderr?: string;
}

function isExecError(error: unknown): error is ExecError {
  return error instanceof Error;
}

async function runBuilt(args: readonly string[], env: NodeJS.ProcessEnv): Promise<BuiltResult> {
  try {
    const result = await exec(process.execPath, [builtCli, ...args], {
      cwd: process.cwd(),
      env,
      timeout: 30_000,
    });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (isExecError(error))
      return {
        exitCode: typeof error.code === "number" ? error.code : 1,
        stdout: typeof error.stdout === "string" ? error.stdout : "",
        stderr: typeof error.stderr === "string" ? error.stderr : "",
      };
    return { exitCode: 1, stdout: "", stderr: String(error) };
  }
}

function requireBuiltPackage(): void {
  assert.ok(
    existsSync(builtCli),
    "dist/src/cli.js is missing; run pnpm build before pnpm test:integration",
  );
}

void test("Given the built package, When the entrypoint runs, Then version and help are available", async () => {
  requireBuiltPackage();
  const version = await runBuilt(["--version"], { ...process.env });
  assert.equal(version.exitCode, 0, version.stderr);
  assert.match(version.stdout, /^\d+\.\d+\.\d+\n$/u);

  const help = await runBuilt(["--help"], { ...process.env });
  assert.equal(help.exitCode, 0, help.stderr);
  assert.match(help.stdout, /doctor/u);
});

void test("Given the built package, When doctor runs twice for the same revision, Then it prints deterministic JSON", async () => {
  requireBuiltPackage();
  const fixture = await fixtureRepository();
  const server = await fixtureSourceServer();
  try {
    const env = { ...process.env, ...sourceEnvironment(server.baseUrl, fixture.headSha) };
    const args = ["doctor", "--json", "--root", fixture.root, "--repository", repository];
    const first = await runBuilt(args, env);
    const second = await runBuilt(args, env);

    assert.equal(first.exitCode, 0, first.stderr);
    assert.equal(second.exitCode, 0, second.stderr);
    assert.equal(first.stderr, "");

    const firstReport = JSON.parse(first.stdout);
    const secondReport = JSON.parse(second.stdout);
    assert.match(String(firstReport.observedAt), /^\d{4}-\d{2}-\d{2}T/u);
    delete firstReport.observedAt;
    delete secondReport.observedAt;
    assert.deepEqual(firstReport, secondReport);
    assert.equal(firstReport.ok, true);
  } finally {
    await server.close();
    await fixture.cleanup();
  }
});

void test("Given the built package and a legacy review, When doctor runs, Then it exits nonzero with JSON blockers", async () => {
  requireBuiltPackage();
  const fixture = await fixtureRepository();
  const server = await fixtureSourceServer();
  try {
    await writeFile(
      join(fixture.root, ".rolling-release", "review.json"),
      '{"schema":1,"legacy":true}\n',
    );

    const env = { ...process.env, ...sourceEnvironment(server.baseUrl, fixture.headSha) };
    const result = await runBuilt(
      ["doctor", "--json", "--root", fixture.root, "--repository", repository],
      env,
    );

    assert.equal(result.exitCode, 1, result.stderr);
    const report = JSON.parse(result.stdout);

    assert.equal(report.ok, false);
    assert.ok(
      report.blockers.some((blocker: { code: string }) => blocker.code === "LEGACY_REVIEW_PRESENT"),
      "expected a legacy review blocker",
    );
  } finally {
    await server.close();
    await fixture.cleanup();
  }
});
