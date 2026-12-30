import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runCli } from "../src/cli/run.ts";
import { parseReleasePlanEvidence } from "../src/domain/release-plan/evidence.ts";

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

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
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
    for (const origin of [
      "https://source.tanstack.com/@other/widget",
      "https://elsewhere.invalid/@acme/widget",
    ]) {
      fixture.git("remote", "set-url", "origin", origin);
      const result = await runPlan(fixture);
      const plan = JSON.parse(result.output);

      assert.equal(result.exitCode, 1);
      assert.equal(plan.status, "blocked");
      assert.deepEqual(
        plan.blockers.map((blocker: { code: string }) => blocker.code),
        ["REPOSITORY_MISMATCH"],
      );
    }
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

void test("[RR-004] Given an older published release, When its peeled tag is missing or disagrees, Then planning blocks", async () => {
  const fixture = await planFixture("sha1");
  try {
    const { git, baseline, source, evidencePath, pullRequests } = fixture;
    const older = git("rev-parse", "v1.2.3^");
    const published = [
      { tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: false },
      { tag: "v1.0.0", targetOid: older, draft: false, prerelease: false },
    ];
    const replay = async (targetOid: string) => {
      await writeEvidence(evidencePath, {
        schema: 1,
        repository,
        provider: "source",
        releaseBranch: "main",
        producer: source,
        source,
        date,
        pullRequests,
        publishedReleases: published.map((record) =>
          record.tag === "v1.0.0" ? { ...record, targetOid } : record,
        ),
      });
      return runPlan(fixture);
    };
    const missing = await replay(older);
    git("tag", "-a", "v1.0.0", "-m", "history", older);
    const wrong = await replay(baseline);
    for (const result of [missing, wrong]) {
      assert.equal(result.exitCode, 1);
      assert.equal(JSON.parse(result.output).blockers[0].code, "BASELINE_EVIDENCE_CONFLICT");
    }
    const matching = await replay(older);
    assert.equal(matching.exitCode, 0);
    assert.equal(JSON.parse(matching.output).version, "1.3.0");
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-004] Given a tag pointing to a tree, When Git cannot determine ancestry, Then the tag is not ignored", async () => {
  const fixture = await planFixture("sha1");
  try {
    fixture.git("tag", "v1.0.0", "HEAD^{tree}");
    const result = await runPlan(fixture);
    assert.equal(result.exitCode, 1);
    assert.equal(JSON.parse(result.output).blockers[0].code, "GIT_UNAVAILABLE");
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-008] Given tracked files larger than the Git read limit, When planning, Then neither can silently disappear", async () => {
  for (const path of [".rolling-release/config.json", "CHANGELOG.md"]) {
    const fixture = await planFixture("sha1", 0);
    try {
      const { git, root, evidencePath } = fixture;
      await writeFile(join(root, path), " ".repeat(16 * 1024 * 1024) + "{}");
      git("add", path);
      git("commit", "-m", "chore: record release evidence");
      git("tag", "v1.2.4");
      const source = git("rev-parse", "HEAD");
      await writeEvidence(evidencePath, {
        schema: 1,
        repository,
        provider: "source",
        releaseBranch: "main",
        producer: source,
        source,
        date,
        publishedReleases: [],
        pullRequests: [],
      });
      const result = await runPlan(fixture);
      assert.equal(result.exitCode, 1, path);
      assert.equal(JSON.parse(result.output).blockers[0].code, "GIT_UNAVAILABLE");
    } finally {
      await fixture.cleanup();
    }
  }
});

void test("[RR-005] Given sibling originals joined by a merge, When replayed in any order, Then both changes appear exactly once", async () => {
  const fixture = await planFixture("sha256", 0);
  try {
    const { git, root, baseline, evidencePath } = fixture;
    const original = (subject: string, parents: string[]) => {
      const tree = git("write-tree");
      const sha = git(
        "commit-tree",
        tree,
        ...parents.flatMap((parent) => ["-p", parent]),
        "-m",
        subject,
      );
      return {
        sha,
        subject,
        parents,
        tree,
        author: "alice",
        gitAuthor: { name: "Fixture", email: "fixture@example.invalid" },
        corroboration: { kind: "local-git" },
      };
    };
    await writeFile(join(root, "first"), "breaking change");
    git("add", "first");
    const left = original("feat(api)!: remove method", [baseline]);
    git("read-tree", baseline);
    await writeFile(join(root, "second"), "patch");
    git("add", "second");
    const right = original("fix(cli): handle missing inputs", [baseline]);
    git("add", "first");
    const joined = original("Merge sibling topic", [left.sha, right.sha]);
    for (const landingKind of ["merge", "squash"]) {
      const source = original(
        "Land topic",
        landingKind === "merge" ? [baseline, joined.sha] : [baseline],
      ).sha;
      git("update-ref", "refs/heads/main", source);
      const pull = (originalCommits: (typeof left)[]) => ({
        number: 41,
        state: "merged",
        commitCount: originalCommits.length,
        base: { repository, ref: "main", sha: baseline },
        head: { repository, ref: "topic", sha: joined.sha, tree: joined.tree },
        landingKind,
        landings: [source],
        originalCommits,
        requiredAction: null,
      });
      const replay = async (...pullRequests: ReturnType<typeof pull>[]) => {
        await writeEvidence(evidencePath, {
          schema: 1,
          repository,
          provider: "source",
          releaseBranch: "main",
          producer: source,
          source,
          date,
          publishedReleases: [],
          pullRequests,
        });
        return runPlan(fixture);
      };
      const first = pull([left, right, joined]);
      const reordered = pull([joined, right, left]);
      const result = await replay(first);
      assert.equal(result.exitCode, 0, result.output);
      const plan = JSON.parse(result.output);
      assert.equal(plan.version, "2.0.0");
      assert.equal(plan.changes.length, 2);
      assert.match(plan.notes, /remove method/u);
      assert.match(plan.notes, /handle missing inputs/u);
      assert.doesNotMatch(plan.notes, /Merge sibling topic/u);
      assert.deepEqual(await replay(reordered), result);
      assert.deepEqual(await replay(reordered, first), result);
      const omitted = await replay(pull([right, joined]));
      assert.equal(omitted.exitCode, 1);
      assert.equal(JSON.parse(omitted.output).blockers[0].code, "ASSOCIATION_CONFLICT");
    }
  } finally {
    await fixture.cleanup();
  }
});

void test("[RR-018] Given live Source evidence, When the public CLI plans, Then it uses exact native commits without writer credentials", async () => {
  const fixture = await planFixture("sha1", 1, true);
  try {
    const captured = parseReleasePlanEvidence(
      JSON.parse(await readFile(fixture.evidencePath, "utf8")),
    );
    const native = captured.pullRequests[0];
    assert.ok(native);
    const original = native.originalCommits[0];
    assert.ok(original);
    const baseUrl = "https://source.example.test/api/v1/";
    const requests: { url: string; method: string; authorization: string | null }[] = [];
    const commit = (sha: string, parents: readonly string[], subject: string) => ({
      sha,
      title: subject,
      message: `${subject}\n`,
      author: { name: "Fixture", email: "fixture@example.invalid" },
      parents,
      tree: native.head.tree,
    });
    const fetcher: typeof fetch = async (input, requestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requests.push({
        url,
        method: requestInit?.method ?? "GET",
        authorization: new Headers(requestInit?.headers).get("authorization"),
      });
      if (url === `${baseUrl}repos/${repository}`)
        return json({
          id: "repo-id",
          owner: "acme",
          name: "widget",
          visibility: "public",
          objectFormat: "sha1",
          defaultBranch: "main",
          archived: false,
          viewerCanAdminister: true,
          branches: ["main"],
        });
      if (url === `${baseUrl}repos/${repository}/pulls?state=closed`)
        return json({
          items: [
            {
              number: native.number,
              state: "merged",
              base: "main",
              head: native.head.ref,
              headSha: native.head.sha,
            },
          ],
          next: null,
        });
      if (url === `${baseUrl}repos/${repository}/pulls/${String(native.number)}`)
        return json({
          number: native.number,
          state: "merged",
          draft: false,
          author: "alice",
          title: "custom squash title",
          body: "",
          base: "main",
          baseSha: native.base.sha,
          head: native.head.ref,
          headRepo: repository,
          headSha: native.head.sha,
          mergeCommitSha: native.landings[0],
        });
      if (url === `${baseUrl}repos/${repository}/pulls/${String(native.number)}/commits`)
        return json({
          baseSha: native.base.sha,
          headSha: native.head.sha,
          mergeBaseSha: native.base.sha,
          available: true,
          unavailable: null,
          tooLarge: null,
          commitsTruncated: false,
          commits: [commit(native.head.sha, original.parents, original.subject)],
          next: null,
        });
      if (url === `${baseUrl}repos/${repository}/commits/${native.head.sha}`)
        return json(commit(native.head.sha, original.parents, original.subject));
      if (url === `${baseUrl}repos/${repository}/commits/${native.landings[0]}`)
        return json(commit(native.landings[0] ?? "", [native.base.sha], "custom: shipped 1"));
      if (url === `${baseUrl}repos/${repository}/releases?limit=100`)
        return json({ releases: [], next: null });
      return json({ error: "unexpected" }, 500);
    };
    const output: string[] = [];
    const errors: string[] = [];
    const exitCode = await runCli(["plan", "--live", "--json", "--repository", repository], {
      cwd: fixture.root,
      env: { TSS_FORGE_URL: baseUrl },
      fetch: fetcher,
      clock: { now: () => new Date("2026-12-30T12:00:00Z") },
      stdout: (text) => output.push(text),
      stderr: (text) => errors.push(text),
    });
    const plan = JSON.parse(output.join(""));
    assert.equal(
      exitCode,
      0,
      `${errors.join("")}\n${output.join("")}\n${JSON.stringify(requests)}`,
    );
    assert.equal(plan.status, "planned");
    assert.equal(plan.objectFormat, "sha1");
    assert.equal(plan.changes.length, 1);
    assert.match(plan.notes, /feat\(export\): add CSV export 1/u);
    assert.doesNotMatch(plan.notes, /custom: shipped 1/u);
    assert.ok(
      requests.every((request) => request.method === "GET" && request.authorization === null),
    );
  } finally {
    await fixture.cleanup();
  }
});
