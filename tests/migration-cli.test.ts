import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runCli } from "../src/cli/run.ts";

const repository = "acme/widget";
const historical = "# Changelog\n\n## v1.2.3\n\n- old\n";

function digest(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-migration-"));
  const environment = { ...process.env };
  for (const key of Object.keys(environment))
    if (key.startsWith("GIT_AUTHOR_") || key.startsWith("GIT_COMMITTER_")) delete environment[key];
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: environment,
    }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("remote", "add", "origin", `https://source.tanstack.com/@${repository}`);
  await mkdir(join(root, ".rolling-release"), { recursive: true });
  await writeFile(join(root, ".rolling-release", "config.json"), "{}\n", "utf8");
  await writeFile(join(root, "CHANGELOG.md"), historical, "utf8");
  git("add", ".");
  git("commit", "-m", "chore(repo): create previous release");
  const prior = git("rev-parse", "HEAD");
  git("tag", "v1.2.2", prior);
  const reviewPath = join(root, ".rolling-release", "review.json");
  const review = {
    schema: 1,
    provider: "source",
    producer: prior,
    repository,
    branch: "main",
    baseline: prior,
    source: prior,
    previousVersion: "1.2.2",
    changes: [],
    version: "1.2.3",
    files: [{ path: "CHANGELOG.md", sha256: digest(historical).slice(7) }],
  };
  await writeFile(reviewPath, JSON.stringify(review), "utf8");
  git("add", ".");
  git("commit", "-m", "chore: baseline");
  const baseline = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  git("tag", "v1.2.3", baseline);
  const subject = "feat(export): add CSV export";
  const head = git("commit-tree", tree, "-p", baseline, "-m", subject);
  const landing = git("commit-tree", tree, "-p", baseline, "-m", "chore(release): v1.3.0");
  git("update-ref", "refs/heads/main", landing);

  const commit = (sha: string, parents: readonly string[], title: string) => ({
    sha,
    tree,
    parents,
    title,
    author: { name: "Fixture", email: "fixture@example.invalid" },
  });
  const mappingCommit = (sha: string, parents: readonly string[], title: string) => ({
    sha,
    tree,
    parents,
    subject: title,
    authorName: "Fixture",
    authorEmail: "fixture@example.invalid",
  });
  const mapping = {
    schema: 1,
    repository,
    pullRequest: 41,
    target: "main",
    baseline: false,
    base: mappingCommit(baseline, [prior], "chore: baseline"),
    head: mappingCommit(head, [baseline], subject),
    landing: mappingCommit(landing, [baseline], "chore(release): v1.3.0"),
    originals: [mappingCommit(head, [baseline], subject)],
  };
  const observation = { state: "merged", landing: baseline, published: true };

  const mappingPath = join(root, "legacy-mappings.json");
  const observationPath = join(root, "legacy-observation.json");

  await writeFile(mappingPath, JSON.stringify([mapping]), "utf8");
  await writeFile(observationPath, JSON.stringify(observation), "utf8");

  const requests: { url: string; method: string }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    requests.push({ url: raw, method: init?.method ?? "GET" });
    if (url.pathname === `/api/v1/repos/${repository}/releases`)
      return json({
        releases: [
          {
            name: "v1.2.3",
            id: "release-1",
            targetOid: baseline,
            body: "notes",
            draft: false,
            prerelease: false,
          },
        ],
        next: null,
      });
    if (url.pathname === `/api/v1/repos/${repository}/pulls/41`)
      return json({
        number: 41,
        state: "merged",
        draft: false,
        author: "alice",
        title: "custom title",
        body: "body",
        base: "main",
        baseSha: baseline,
        head: "feature",
        headRepo: repository,
        headSha: head,
        mergeCommitSha: landing,
      });
    if (url.pathname === `/api/v1/repos/${repository}/commits/${head}`)
      return json(commit(head, [baseline], subject));
    if (url.pathname === `/api/v1/repos/${repository}/commits/${landing}`)
      return json(commit(landing, [baseline], "chore(release): v1.3.0"));
    if (url.pathname === `/api/v1/repos/${repository}/pulls/41/commits`)
      return json({
        available: true,
        unavailable: null,
        tooLarge: null,
        commitsTruncated: false,
        headSha: head,
        baseSha: baseline,
        mergeBaseSha: baseline,
        commits: [commit(head, [baseline], subject)],
        next: null,
      });
    return json({}, 404);
  };
  return {
    root,
    baseline,
    head,
    landing,
    reviewPath,
    mappingPath,
    observationPath,
    fetch,
    requests,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

async function run(f: Awaited<ReturnType<typeof fixture>>, args: readonly string[]) {
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCli(args, {
    cwd: f.root,
    env: {},
    fetch: f.fetch,
    stdout: (text) => output.push(text),
    stderr: (text) => errors.push(text),
  });
  return { exitCode, output: output.join(""), errors: errors.join("") };
}

void test("M8 migrate dry-run verifies real Git and controlled native history", async () => {
  const f = await fixture();
  try {
    const result = await run(f, [
      "migrate",
      "--dry-run",
      "--json",
      "--repository",
      repository,
      "--mapping",
      f.mappingPath,
      "--observation",
      f.observationPath,
    ]);
    assert.equal(result.exitCode, 0, `${result.errors}\n${result.output}`);
    const report = JSON.parse(result.output);
    assert.equal(report.status, "ready");
    assert.equal(report.baseline.reference, "v1.2.3");
    assert.equal(report.historicalChangelog.sha256, digest(historical));
    assert.equal(
      f.requests.every((request) => request.method === "GET"),
      true,
    );
    assert.equal(await readFile(join(f.root, "CHANGELOG.md"), "utf8"), historical);
  } finally {
    await f.cleanup();
  }
});

void test("M8 migrate requires dry-run and rejects invalid inputs safely", async () => {
  const f = await fixture();
  try {
    const missingDryRun = await run(f, ["migrate", "--json", "--repository", repository]);
    assert.equal(missingDryRun.exitCode, 1);
    assert.match(missingDryRun.errors, /--dry-run/u);

    await writeFile(f.mappingPath, "not-json", "utf8");
    const invalid = await run(f, [
      "migrate",
      "--dry-run",
      "--json",
      "--repository",
      repository,
      "--mapping",
      f.mappingPath,
    ]);
    assert.equal(invalid.exitCode, 1);
    assert.match(invalid.errors, /Mapping is invalid JSON/u);
    assert.doesNotMatch(invalid.errors, /at .*:/u);
  } finally {
    await f.cleanup();
  }
});

void test("M8 migrate consumers reports captured blockers without live qualification", async () => {
  const f = await fixture();
  try {
    const path = join(f.root, "consumers.json");
    await writeFile(
      path,
      await readFile(new URL("./fixtures/captured/consumer-pins.json", import.meta.url), "utf8"),
      "utf8",
    );
    const result = await run(f, [
      "migrate",
      "--dry-run",
      "--json",
      "--repository",
      repository,
      "--consumers",
      path,
    ]);
    assert.equal(result.exitCode, 1, result.errors);
    const report = JSON.parse(result.output);
    assert.equal(report.live, "not-performed");
    assert.equal(report.consumers.length, 5);
    assert.ok(
      report.consumers.every((consumer: { status: string }) => consumer.status === "blocked"),
    );
  } finally {
    await f.cleanup();
  }
});

void test("M8 migrate reports pending state without adopting", async () => {
  const f = await fixture();
  try {
    await writeFile(f.observationPath, JSON.stringify({ state: "open" }), "utf8");
    const result = await run(f, [
      "migrate",
      "--dry-run",
      "--json",
      "--repository",
      repository,
      "--mapping",
      f.mappingPath,
      "--observation",
      f.observationPath,
    ]);
    assert.equal(result.exitCode, 1);
    const report = JSON.parse(result.output);
    assert.equal(report.status, "pending", result.output);
    assert.deepEqual(report.blockers, []);
  } finally {
    await f.cleanup();
  }
});
