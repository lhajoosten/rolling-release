import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runCli } from "../src/cli/run.ts";

const repository = "acme/widget";
const date = "2026-12-30";

interface GitFixture {
  readonly root: string;
  readonly git: (...args: string[]) => string;
  readonly cleanup: () => Promise<void>;
}

async function gitFixture(): Promise<GitFixture> {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-plan-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
  return {
    root,
    git,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

function init(git: GitFixture["git"], objectFormat: "sha1" | "sha256"): void {
  git("init", ...(objectFormat === "sha256" ? ["--object-format=sha256"] : []), "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
}

interface PlanFixture extends GitFixture {
  readonly baseline: string;
  readonly source: string;
  readonly evidencePath: string;
  readonly pullRequests: readonly unknown[];
}

async function planFixture(
  objectFormat: "sha1" | "sha256",
  count = 1,
  customSquash = false,
): Promise<PlanFixture> {
  const fixture = await gitFixture();
  const { git, root } = fixture;
  init(git, objectFormat);
  git("commit", "--allow-empty", "-m", "chore: baseline");
  const baseline = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  git("tag", "v1.2.3", baseline);

  const pullRequests: unknown[] = [];
  let parent = baseline;
  let source = baseline;
  for (let index = 0; index < count; index++) {
    const subject = `feat(export): add CSV export ${String(index + 1)}`;
    const head = git("commit-tree", tree, "-p", parent, "-m", subject);
    const landingSubject = customSquash ? `custom: shipped ${String(index + 1)}` : subject;
    const landing = git("commit-tree", tree, "-p", parent, "-m", landingSubject);
    git("update-ref", "refs/heads/main", landing);
    pullRequests.push({
      number: 41 + index,
      state: "merged",
      base: { repository, ref: "main", sha: parent },
      head: { repository, ref: `feature-${String(index + 1)}`, sha: head, tree },
      landingKind: "squash",
      landings: [landing],
      originalCommits: [
        {
          sha: head,
          subject,
          author: "alice",
          parents: [parent],
          tree,
        },
      ],
      requiredAction: null,
    });
    parent = landing;
    source = landing;
  }

  const evidence = {
    schema: 1,
    repository,
    provider: "source",
    releaseBranch: "main",
    source,
    date,
    publishedReleases: [{ tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: false }],
    pullRequests,
  };
  const evidencePath = join(root, "plan-evidence.json");
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  return { ...fixture, baseline, source, evidencePath, pullRequests };
}

async function writeEvidence(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function runPlan(fixture: PlanFixture, evidencePath = fixture.evidencePath) {
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCli(
    ["plan", "--json", "--repository", repository, "--evidence", evidencePath],
    {
      cwd: fixture.root,
      env: {},
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
    },
  );
  return { exitCode, output: output.join(""), errors: errors.join("") };
}

void test("Given native SHA-1 and SHA-256 repositories, When plan runs, Then it is deterministic and read-only", async () => {
  for (const objectFormat of ["sha1", "sha256"] as const) {
    const fixture = await planFixture(objectFormat);
    try {
      const before = fixture.git("status", "--porcelain");
      const first = await runPlan(fixture);
      const second = await runPlan(fixture);
      const plan = JSON.parse(first.output);

      assert.equal(first.exitCode, 0, `${first.errors}\n${first.output}`);
      assert.equal(second.output, first.output);
      assert.equal(plan.status, "planned");
      assert.equal(plan.objectFormat, objectFormat);
      assert.equal(plan.version, "1.3.0");
      assert.match(plan.digest, /^sha256:[a-f0-9]{64}$/u);
      assert.equal(plan.changes.length, 1);
      assert.equal(fixture.git("status", "--porcelain"), before);
    } finally {
      await fixture.cleanup();
    }
  }
});

void test("Given a custom squash subject, When plan runs, Then only the original subject is rendered", async () => {
  const fixture = await planFixture("sha1", 1, true);
  try {
    const result = await runPlan(fixture);
    const plan = JSON.parse(result.output);

    assert.equal(result.exitCode, 0, result.errors);
    assert.equal(plan.status, "planned");
    assert.match(plan.notes, /feat\(export\): add CSV export 1/u);
    assert.doesNotMatch(plan.notes, /custom: shipped 1/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("Given invalid evidence JSON, When plan runs, Then it returns structured blocked JSON", async () => {
  const fixture = await planFixture("sha1");
  try {
    const invalid = `${fixture.evidencePath}.invalid`;
    await writeFile(invalid, "{not json\n", "utf8");
    const result = await runPlan(fixture, invalid);
    const plan = JSON.parse(result.output);

    assert.equal(result.exitCode, 1);
    assert.equal(plan.status, "blocked");
    assert.deepEqual(
      plan.blockers.map((blocker: { code: string }) => blocker.code),
      ["EVIDENCE_INVALID"],
    );
    await rm(invalid, { force: true });
  } finally {
    await fixture.cleanup();
  }
});

void test("Given no stable tag and no reviewed start, When plan runs, Then it blocks", async () => {
  const fixture = await planFixture("sha1");
  try {
    fixture.git("tag", "-d", "v1.2.3");
    const result = await runPlan(fixture);
    const plan = JSON.parse(result.output);

    assert.equal(result.exitCode, 1);
    assert.equal(plan.status, "blocked");
    assert.deepEqual(
      plan.blockers.map((blocker: { code: string }) => blocker.code),
      ["BASELINE_MISSING"],
    );
  } finally {
    await fixture.cleanup();
  }
});

void test("Given 100+ rapid landings and shuffled evidence, When plan runs, Then every landing is included once", async () => {
  const fixture = await planFixture("sha256", 101);
  try {
    const first = await runPlan(fixture);
    const evidence = JSON.parse(await readFile(fixture.evidencePath, "utf8"));
    evidence.pullRequests = evidence.pullRequests.toReversed();
    const shuffled = `${fixture.evidencePath}.shuffled`;
    await writeEvidence(shuffled, evidence);
    const second = await runPlan(fixture, shuffled);

    const plan = JSON.parse(first.output);
    const shuffledPlan = JSON.parse(second.output);
    assert.equal(first.exitCode, 0, first.errors);
    assert.equal(second.exitCode, 0, second.errors);
    assert.equal(plan.status, "planned");
    assert.equal(plan.changes.length, 101);
    assert.equal(plan.digest, shuffledPlan.digest);
    assert.equal(first.output, second.output);
    await rm(shuffled, { force: true });
  } finally {
    await fixture.cleanup();
  }
});

void test("Given the plan CLI, When help or required inputs are checked, Then it fails safely", async () => {
  const fixture = await planFixture("sha1");
  const output: string[] = [];
  const errors: string[] = [];
  const runtime = {
    cwd: fixture.root,
    env: {},
    stdout: (text: string) => output.push(text),
    stderr: (text: string) => errors.push(text),
  };
  try {
    assert.equal(await runCli(["plan", "--help"], runtime), 0);
    assert.match(output.join(""), /--evidence/u);
    output.length = 0;
    errors.length = 0;

    assert.equal(await runCli(["plan"], runtime), 1);
    assert.match(errors.join(""), /Repository is required/u);
    errors.length = 0;

    assert.equal(await runCli(["plan", "--repository", repository], runtime), 1);
    assert.match(errors.join(""), /Evidence is required/u);
    errors.length = 0;

    assert.equal(await runCli(["plan", "--repository", repository, "--unknown"], runtime), 1);
    assert.match(errors.join(""), /Unknown plan option/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("Given the plan CLI without JSON, When it succeeds, Then it prints a concise human report", async () => {
  const fixture = await planFixture("sha1");
  const output: string[] = [];
  try {
    const exitCode = await runCli(
      ["plan", "--repository", repository, "--evidence", fixture.evidencePath],
      {
        cwd: fixture.root,
        env: {},
        stdout: (text) => output.push(text),
        stderr: () => {},
      },
    );
    assert.equal(exitCode, 0);
    assert.match(output.join(""), /Status: PLANNED/u);
    assert.match(output.join(""), /Version: v1\.3\.0/u);
    assert.match(output.join(""), /Digest: sha256:[a-f0-9]{64}/u);
  } finally {
    await fixture.cleanup();
  }
});
