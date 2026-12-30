import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { runCli } from "../src/cli/run.ts";

const exec = promisify(execFile);
const pin = "a".repeat(40);
const repository = "acme/widget";

async function fixtureRepository() {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-cli-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  await mkdir(join(root, ".rolling-release"), { recursive: true });
  await mkdir(join(root, ".source", "workflows"), { recursive: true });
  await writeFile(join(root, ".rolling-release", "config.json"), '{"publishImage":false}\n');
  await writeFile(join(root, "package.json"), '{"name":"widget","version":"0.1.0"}\n');
  await writeFile(
    join(root, ".source", "workflows", "rolling-release.ts"),
    `import { rollingRelease } from "src:lhajoosten/rolling-release@${pin}/.source/rolling-release.ts";\nexport default rollingRelease();\n`,
  );
  await writeFile(
    join(root, ".source", "src.lock"),
    JSON.stringify({
      version: 1,
      imports: {
        [`lhajoosten/rolling-release@${pin}`]: {
          commit: pin,
          tree: "d".repeat(40),
          hash: "sha256:" + "e".repeat(64),
        },
      },
    }),
  );
  git("add", ".");
  git("commit", "-m", "chore(fixture): seed release repository");
  git("tag", "v0.1.0");
  return {
    root,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
    },
    git,
  };
}

async function fixtureSourceServer() {
  const requests: { method: string; url: string; authorization: string | null }[] = [];
  const metadata = {
    id: "repo-id",
    owner: "acme",
    name: "widget",
    visibility: "public",
    objectFormat: "sha1",
    defaultBranch: "main",
    archived: false,
    viewerCanAdminister: true,
    branches: ["main"],
  };
  const branchRules = [
    {
      pattern: "main",
      requirePull: true,
      requiredChecks: ["hidden:lint-gate/scan"],
      requireUpToDate: true,
      skippedCountsAsPassed: false,
      requiredApprovals: 0,
      requireCodeOwnerApproval: false,
      dismissStaleApprovals: true,
      requireLinearHistory: true,
      requireConversationResolution: false,
    },
  ];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method ?? "",
      url: request.url ?? "",
      authorization: request.headers.authorization ?? null,
    });
    const send = (value: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
      return undefined;
    };
    const path = request.url ?? "";
    if (path === `/api/v1/repos/${repository}`) return send(metadata);
    if (path === `/api/v1/repos/${repository}/ci/rules`) return send(branchRules);
    if (path === `/api/v1/repos/${repository}/tag-rules`) return send([{ pattern: "v*" }]);
    if (path === `/api/v1/repos/${repository}/releases?limit=100`)
      return send({ releases: [], next: null });
    if (path === `/api/v1/repos/${repository}/commits/${pin}`) return send({ sha: pin });
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not found" }));
    return undefined;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/`;
  return {
    baseUrl,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function sourceEnvironment(baseUrl: string): NodeJS.ProcessEnv {
  return {
    TSS_FORGE_URL: baseUrl,
    TSS_TOKEN: "fixture-token",
    TSS_REPO: repository,
    TSS_ACTOR: "lhajoosten",
    TANSTACK_SOURCE_JOB_ID: "fixture-job",
    ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/main",
    ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "protected",
  };
}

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
  assert.match(output.join(""), /^\d+\.\d+\.\d+\n$/u);
  assert.deepEqual(errors, []);
});

void test("unknown commands and malformed options fail with safe messages", async () => {
  const errors: string[] = [];
  const runtime = {
    stdout: () => {},
    stderr: (text: string) => errors.push(text),
    env: {},
  };

  assert.equal(await runCli(["publish"], runtime), 1);
  assert.match(errors.join(""), /Unknown command: publish/u);
  errors.length = 0;
  assert.equal(await runCli(["doctor", "--unknown"], runtime), 1);
  assert.match(errors.join(""), /Unknown doctor option/u);
  errors.length = 0;
  assert.equal(await runCli(["doctor", "--root"], runtime), 1);
  assert.match(errors.join(""), /--root requires a path/u);
});

void test("Given a ready repository, When doctor runs through the CLI, Then it reports OK, stays read-only and exits zero", async () => {
  const fixture = await fixtureRepository();
  const server = await fixtureSourceServer();
  try {
    const output: string[] = [];
    const errors: string[] = [];
    const runtime = {
      cwd: fixture.root,
      env: sourceEnvironment(server.baseUrl),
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
      env: sourceEnvironment(server.baseUrl),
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

void test("Given the packaged entrypoint, When invoked as a subprocess, Then it prints deterministic JSON for the same revision", async () => {
  const fixture = await fixtureRepository();
  const server = await fixtureSourceServer();
  try {
    const environment = { ...process.env, ...sourceEnvironment(server.baseUrl) };
    const args = [
      "src/cli.ts",
      "doctor",
      "--json",
      "--root",
      fixture.root,
      "--repository",
      repository,
    ];
    const first = await exec(process.execPath, args, {
      cwd: process.cwd(),
      env: environment,
      timeout: 30_000,
    });
    const second = await exec(process.execPath, args, {
      cwd: process.cwd(),
      env: environment,
      timeout: 30_000,
    });

    const firstReport = JSON.parse(first.stdout);
    const secondReport = JSON.parse(second.stdout);
    assert.match(firstReport.observedAt, /^\d{4}-\d{2}-\d{2}T/u);
    assert.match(secondReport.observedAt, /^\d{4}-\d{2}-\d{2}T/u);
    delete firstReport.observedAt;
    delete secondReport.observedAt;
    assert.deepEqual(firstReport, secondReport);
    assert.equal(firstReport.ok, true);
    assert.equal(first.stderr, "");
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
