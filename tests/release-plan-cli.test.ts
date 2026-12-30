import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

function gitEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const key of Object.keys(environment))
    if (key.startsWith("GIT_AUTHOR_") || key.startsWith("GIT_COMMITTER_")) delete environment[key];
  return environment;
}

async function gitFixture(): Promise<GitFixture> {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-plan-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: gitEnvironment(),
    }).trim();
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
  git("remote", "add", "origin", `https://source.tanstack.com/@${repository}`);
  git("commit", "--allow-empty", "-m", "chore: baseline");
  await mkdir(join(root, ".rolling-release"), { recursive: true });
  await writeFile(join(root, ".rolling-release", "config.json"), "{}\n", "utf8");
  git("add", ".rolling-release/config.json");
  git("commit", "-m", "chore: configure releases");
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
      commitCount: 1,
      base: { repository, ref: "main", sha: parent },
      head: { repository, ref: `feature-${String(index + 1)}`, sha: head, tree },
      landingKind: "squash",
      landings: [landing],
      originalCommits: [
        {
          sha: head,
          subject,
          author: "alice",
          gitAuthor: { name: "Fixture", email: "fixture@example.invalid" },
          parents: [parent],
          tree,
          corroboration: { kind: "local-git" },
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
    producer: source,
    source,
    date,
    publishedReleases: [],
    pullRequests,
  };
  const evidencePath = join(root, "plan-evidence.json");
  await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  return { ...fixture, baseline, source, evidencePath, pullRequests };
}

async function writeEvidence(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function runPlan(
  fixture: { readonly root: string; readonly evidencePath?: string },
  evidencePath?: string,
) {
  const target = evidencePath ?? fixture.evidencePath;
  if (target === undefined) throw new Error("Plan evidence path is required");
  const output: string[] = [];
  const errors: string[] = [];
  const exitCode = await runCli(
    ["plan", "--json", "--repository", repository, "--evidence", target],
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

void test("[RR-005] Given a genuine base outside landing ancestry, When plan runs, Then it blocks", async () => {
  const fixture = await planFixture("sha1");
  try {
    const tree = fixture.git("rev-parse", "HEAD^{tree}");
    const wrongBase = fixture.git(
      "commit-tree",
      tree,
      "-p",
      fixture.baseline,
      "-m",
      "chore: unrelated",
    );
    const head = fixture.git(
      "commit-tree",
      tree,
      "-p",
      wrongBase,
      "-m",
      "fix(export): retain settings",
    );
    const evidence = JSON.parse(await readFile(fixture.evidencePath, "utf8"));
    const pull = evidence.pullRequests[0];
    pull.base.sha = wrongBase;
    pull.head.sha = head;
    pull.originalCommits[0].sha = head;
    pull.originalCommits[0].subject = "fix(export): retain settings";
    pull.originalCommits[0].parents = [wrongBase];
    const path = `${fixture.evidencePath}.wrong-base`;
    await writeEvidence(path, evidence);

    const result = await runPlan(fixture, path);
    const plan = JSON.parse(result.output);

    assert.equal(plan.status, "blocked", `${result.errors}\n${result.output}`);
    assert.deepEqual(
      plan.blockers.map((blocker: { code: string }) => blocker.code),
      ["ASSOCIATION_CONFLICT"],
    );
    await rm(path, { force: true });
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-005] Given an older claimed base that includes released history, When plan runs, Then it blocks", async () => {
  const fixture = await gitFixture();
  const { git, root } = fixture;
  init(git, "sha1");
  git("remote", "add", "origin", `https://source.tanstack.com/@${repository}`);
  await mkdir(join(root, ".rolling-release"), { recursive: true });
  await writeFile(join(root, ".rolling-release", "config.json"), "{}\n", "utf8");
  git("add", ".rolling-release/config.json");
  git("commit", "-m", "chore: configure releases");
  const oldBase = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-m", "feat(api)!: remove old API");
  const released = git("rev-parse", "HEAD");
  git("tag", "v2.0.0", released);
  git("commit", "--allow-empty", "-m", "fix(export): retain settings");
  const landing = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const head = execFileSync(
    "git",
    ["commit-tree", tree, "-p", released, "-m", "fix(export): retain settings"],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...gitEnvironment(),
        GIT_AUTHOR_DATE: "2026-12-29T10:00:00+00:00",
        GIT_COMMITTER_DATE: "2026-12-29T10:00:00+00:00",
      },
    },
  ).trim();

  const evidence = {
    schema: 1,
    repository,
    provider: "source",
    releaseBranch: "main",
    producer: landing,
    source: landing,
    date,
    publishedReleases: [{ tag: "v2.0.0", targetOid: released, draft: false, prerelease: false }],
    pullRequests: [
      {
        number: 42,
        state: "merged",
        commitCount: 2,
        base: { repository, ref: "main", sha: oldBase },
        head: { repository, ref: "feature-export", sha: head, tree },
        landingKind: "squash",
        landings: [landing],
        originalCommits: [
          {
            sha: released,
            subject: "feat(api)!: remove old API",
            author: "alice",
            gitAuthor: { name: "Fixture", email: "fixture@example.invalid" },
            parents: [oldBase],
            tree,
            corroboration: { kind: "local-git" },
          },
          {
            sha: head,
            subject: "fix(export): retain settings",
            author: "alice",
            gitAuthor: { name: "Fixture", email: "fixture@example.invalid" },
            parents: [released],
            tree,
            corroboration: { kind: "local-git" },
          },
        ],
        requiredAction: null,
      },
    ],
  };
  const path = join(root, "old-base-evidence.json");
  await writeEvidence(path, evidence);

  const result = await runPlan(fixture, path);
  const plan = JSON.parse(result.output);

  assert.equal(plan.status, "blocked", `${result.errors}\n${result.output}`);
  assert.deepEqual(
    plan.blockers.map((blocker: { code: string }) => blocker.code),
    ["ASSOCIATION_CONFLICT"],
  );
  await rm(path, { force: true });
  await fixture.cleanup();
});

void test("[RR-006] Given uncommitted configuration, When plan runs, Then the source revision governs", async () => {
  const fixture = await planFixture("sha1");
  try {
    await writeFile(
      join(fixture.root, ".rolling-release", "config.json"),
      `${JSON.stringify({ targetMajor: 2 }, null, 2)}\n`,
      "utf8",
    );
    const result = await runPlan(fixture);
    const plan = JSON.parse(result.output);

    assert.equal(result.exitCode, 0, result.errors);
    assert.equal(plan.status, "planned");
    assert.equal(plan.version, "1.3.0");
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-006] Given an unknown classification, When the human plan runs, Then normalization diagnostics are actionable", async () => {
  const fixture = await planFixture("sha1");
  try {
    const subject = "improve(export): make better";
    const head = fixture.git(
      "commit-tree",
      fixture.git("rev-parse", "HEAD^{tree}"),
      "-p",
      fixture.baseline,
      "-m",
      subject,
    );
    const landing = fixture.git(
      "commit-tree",
      fixture.git("rev-parse", "HEAD^{tree}"),
      "-p",
      fixture.baseline,
      "-m",
      subject,
    );
    fixture.git("update-ref", "refs/heads/main", landing);
    const evidence = JSON.parse(await readFile(fixture.evidencePath, "utf8"));
    evidence.producer = landing;
    evidence.source = landing;
    const pull = evidence.pullRequests[0];
    pull.head.sha = head;
    pull.landings = [landing];
    pull.originalCommits[0].sha = head;
    pull.originalCommits[0].subject = subject;
    const path = `${fixture.evidencePath}.unknown`;
    await writeEvidence(path, evidence);

    const output: string[] = [];
    const errors: string[] = [];
    const exitCode = await runCli(["plan", "--repository", repository, "--evidence", path], {
      cwd: fixture.root,
      env: {},
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
    });
    const report = output.join("");
    assert.equal(exitCode, 1, errors.join(""));
    assert.match(report, /CLASSIFICATION_UNKNOWN/u);
    assert.ok(report.includes(`Commit: ${head}`));
    assert.ok(report.includes(`Subject: ${subject}`));
    assert.match(report, /Normalization required: yes/u);
    await rm(path, { force: true });
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-008] Given a different local origin, When plan runs, Then repository binding blocks", async () => {
  const fixture = await planFixture("sha1");
  try {
    fixture.git("remote", "set-url", "origin", "https://source.tanstack.com/@other/widget");
    const result = await runPlan(fixture);
    const plan = JSON.parse(result.output);

    assert.equal(result.exitCode, 1);
    assert.equal(plan.status, "blocked");
    assert.deepEqual(
      plan.blockers.map((blocker: { code: string }) => blocker.code),
      ["REPOSITORY_MISMATCH"],
    );
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-004] Given a branch in the tags namespace, When plan runs, Then it is not a release tag", async () => {
  const fixture = await planFixture("sha1");
  try {
    fixture.git("branch", "tags/v1.10.0", fixture.baseline);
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
