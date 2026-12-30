import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseReleaseConfig } from "../src/domain/config/release-config.ts";
import { consistentSourceLock } from "../src/domain/doctor/pin.ts";
import {
  decodeBranchRules,
  decodeRepositoryMetadata,
  decodeTagRules,
} from "../src/domain/doctor/validation.ts";
import { isFullGitObjectId } from "../src/domain/git/object-id.ts";

type JsonObject = Record<string, unknown>;
const fixtureUrl = (name: string) => new URL(`./fixtures/captured/${name}`, import.meta.url);
const fullSha = (value: unknown): boolean => isFullGitObjectId(value);

function record(value: unknown, label: string): JsonObject {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value), label);
  return Object.fromEntries(Object.entries(value));
}

function array(value: unknown, label: string): readonly unknown[] {
  assert.ok(Array.isArray(value), label);
  return value;
}

function string(value: unknown, label: string): string {
  assert.ok(typeof value === "string", label);
  return value;
}

function boolean(value: unknown, label: string): boolean {
  assert.equal(typeof value, "boolean", label);
  return value === true;
}

async function fixture(name: string): Promise<{ raw: string; data: JsonObject }> {
  const raw = await readFile(fixtureUrl(name), "utf8");
  return { raw, data: record(JSON.parse(raw), name) };
}

function objectKeys(value: unknown, keys: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) objectKeys(item, keys);
    return keys;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      keys.push(key);
      objectKeys(nested, keys);
    }
  }
  return keys;
}

void test("Given captured fixtures, When loaded, Then they are credential-free schema 1 captures", async () => {
  const names = [
    "source-prs.json",
    "source-policies.json",
    "consumer-pins.json",
    "github-flows.json",
  ];
  for (const name of names) {
    const { raw, data } = await fixture(name);
    assert.equal(data.schema, 1, name);
    assert.match(
      string(data.capturedAt, `${name} capturedAt`),
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u,
    );
    assert.ok(string(data.captureMethod, `${name} captureMethod`).length > 0, name);
    for (const key of objectKeys(data))
      assert.doesNotMatch(key, /^(?:authorization|password|secret|token|credentials?)$/iu, name);
    assert.doesNotMatch(
      raw,
      /\bBearer\s+[A-Za-z0-9._~-]{8,}|\bBasic\s+[A-Za-z0-9+/=]{8,}|\b(?:ghp|ghs|github_pat)_[A-Za-z0-9_]+/u,
      name,
    );
  }
});

void test("Given Source PR captures, When inspected, Then required PRs and commit evidence are complete", async () => {
  const { data } = await fixture("source-prs.json");
  const pulls = array(data.pullRequests, "pullRequests").map((value) => record(value, "pull"));
  const commitEvidence = array(data.localCommitEvidence, "localCommitEvidence").map((value) =>
    record(value, "commit evidence"),
  );
  const headEvidence = array(data.headCommitEvidence, "headCommitEvidence").map((value) =>
    record(value, "head commit evidence"),
  );
  const expected = [
    ["lhajoosten/rolling-release", 275, "docs: refresh project banner"],
    [
      "lhajoosten/rolling-release",
      276,
      "docs(governance): standardize Source repository governance",
    ],
    ["lhajoosten/rolling-release", 277, "fix(source): refresh stable release drafts safely"],
    [
      "lhajoosten/rolling-release",
      278,
      "fix(source): recover transient reads and verify updated squash landings",
    ],
    ["lhajoosten/lint-gate", 175, "docs: refresh project banner"],
    ["lhajoosten/lint-gate", 176, "docs(governance): standardize Source repository governance"],
    [
      "lhajoosten/lint-gate",
      177,
      "feat(check)!: verify native engines and architecture profiles against trusted policy",
    ],
    ["lhajoosten/lint-gate", 178, "chore: pin Rolling Release v1.3.3"],
    ["lhajoosten/upkeep-bot", 298, "docs: refresh project banner"],
    ["lhajoosten/upkeep-bot", 299, "docs(governance): standardize Source repository governance"],
    ["lhajoosten/upkeep-bot", 300, "chore: pin Rolling Release v1.3.3"],
    ["lhajoosten/product-tree", 497, "feat(products): add opt-in GitHub consent transport"],
  ] as const;
  const localCommits = new Map<string, JsonObject>();
  for (const commit of commitEvidence) {
    const repository = string(commit.repository, "commit repository");
    const sha = string(commit.commit, "commit sha");
    assert.ok(fullSha(sha), `${repository} commit is a full object ID`);
    assert.ok(fullSha(commit.tree), `${repository} tree is a full object ID`);
    assert.ok(array(commit.parents, "parents").length > 0, `${repository} has parents`);
    for (const parent of array(commit.parents, "parents"))
      assert.ok(fullSha(parent), `${repository} parent is a full object ID`);
    assert.ok(string(commit.subject, "subject").length > 0);
    localCommits.set(`${repository}@${sha}`, commit);
  }
  const headCommits = new Map<string, JsonObject>();
  for (const commit of headEvidence) {
    const repository = string(commit.repository, "head commit repository");
    const sha = string(commit.commit, "head commit sha");
    assert.ok(fullSha(sha), `${repository} head commit is a full object ID`);
    assert.ok(fullSha(commit.tree), `${repository} head tree is a full object ID`);
    assert.ok(array(commit.parents, "head parents").length > 0, `${repository} head has parents`);
    for (const parent of array(commit.parents, "head parents"))
      assert.ok(fullSha(parent), `${repository} head parent is a full object ID`);
    assert.ok(string(commit.subject, "head subject").length > 0);
    headCommits.set(`${repository}@${sha}`, commit);
  }
  for (const [repository, number, title] of expected) {
    const pull = pulls.find(
      (candidate) => candidate.repository === repository && candidate.number === number,
    );
    assert.ok(pull, `${repository}#${number}`);
    assert.equal(pull.title, title, `${repository}#${number} title`);
    assert.equal(pull.state, "merged", `${repository}#${number} state`);
    assert.equal(
      pull.base,
      repository === "lhajoosten/product-tree" && number === 497
        ? "feat/github-refresh-exchange"
        : "main",
    );
    for (const field of ["baseSha", "headSha", "mergeCommitSha"] as const)
      assert.ok(fullSha(pull[field]), `${repository}#${number} ${field}`);
    const landing = localCommits.get(`${repository}@${String(pull.mergeCommitSha)}`);
    assert.ok(landing, `${repository}#${number} merge commit evidence`);
    const head = headCommits.get(`${repository}@${String(pull.headSha)}`);
    assert.ok(head, `${repository}#${number} original head commit evidence`);
    assert.equal(
      head.tree,
      landing.tree,
      `${repository}#${number} head tree must equal the landing tree`,
    );
  }
  assert.match(
    string(pulls.find((pull) => pull.number === 497)?.body, "product-tree body"),
    /GitHub consent/u,
  );
});

void test("Given Source policy captures, When inspected, Then protection and repository capabilities are recorded", async () => {
  const { data } = await fixture("source-policies.json");
  const repositories = array(data.repositories, "repositories").map((value) =>
    record(value, "repository policy"),
  );
  const expected = new Map([
    ["lhajoosten/rolling-release", { tags: true, visibility: "public" }],
    ["lhajoosten/lint-gate", { tags: true, visibility: "public" }],
    ["lhajoosten/upkeep-bot", { tags: true, visibility: "public" }],
    ["lhajoosten/product-tree", { tags: false, visibility: "public" }],
    ["lhajoosten/observabot", { tags: false, visibility: "private" }],
  ]);
  assert.equal(repositories.length, expected.size);
  for (const entry of repositories) {
    const repository = string(entry.repository, "repository");
    const metadata = record(entry.metadata, `${repository} metadata`);
    assert.equal(metadata.owner, repository.split("/")[0], repository);
    assert.equal(metadata.name, repository.split("/")[1], repository);
    assert.equal(metadata.defaultBranch, "main", repository);
    assert.equal(metadata.objectFormat, "sha1", repository);
    assert.equal(boolean(metadata.viewerCanAdminister, `${repository} admin`), true, repository);
    assert.equal(metadata.visibility, expected.get(repository)?.visibility, repository);
    const decodedMetadata = decodeRepositoryMetadata(metadata);
    assert.ok(decodedMetadata, `${repository} metadata decodes through the production contract`);
    assert.equal(
      decodedMetadata.branches.includes("main"),
      true,
      `${repository} recorded branches include the release branch`,
    );
    assert.ok(
      decodeBranchRules(entry.branchRules) !== null,
      `${repository} branch rules decode through the production contract`,
    );
    const branchRules = array(entry.branchRules, `${repository} branchRules`).map((value) =>
      record(value, "branch rule"),
    );
    const mainRule = branchRules.find((rule) => rule.pattern === "main");
    assert.ok(mainRule, `${repository} main rule`);
    for (const field of ["requirePull", "requireUpToDate", "requireLinearHistory"] as const)
      assert.equal(boolean(mainRule[field], `${repository} ${field}`), true, repository);
    assert.deepEqual(mainRule.requiredChecks, ["hidden:lint-gate/scan"], repository);
    const tagRules = array(entry.tagRules, `${repository} tagRules`);
    assert.ok(
      decodeTagRules(entry.tagRules) !== null,
      `${repository} tag rules decode through the production contract`,
    );
    assert.equal(
      tagRules.some((rule) => record(rule, "tag rule").pattern === "v*"),
      expected.get(repository)?.tags,
      repository,
    );
  }
});

void test("Given consumer captures, When inspected, Then pins, manifests and bootstrap gaps stay explicit", async () => {
  const { data } = await fixture("consumer-pins.json");
  const consumers = array(data.consumers, "consumers").map((value) => record(value, "consumer"));
  const expected = new Map([
    ["lhajoosten/rolling-release", "v1.3.3"],
    ["lhajoosten/lint-gate", "v0.11.1"],
    ["lhajoosten/upkeep-bot", "v0.13.1"],
    ["lhajoosten/product-tree", "v0.9.1"],
    ["lhajoosten/observabot", null],
  ]);
  assert.equal(consumers.length, expected.size);
  for (const consumer of consumers) {
    const repository = string(consumer.repository, "consumer repository");
    assert.equal(consumer.expectedLatestTag, expected.get(repository), repository);
    assert.ok(fullSha(consumer.checkoutHead), `${repository} checkout head`);
    assert.ok(array(consumer.manifestFiles, "manifestFiles").length > 0, repository);
    assert.ok(Array.isArray(consumer.stableTags), `${repository} stableTags`);
    const latest = expected.get(repository);
    if (latest === null) assert.deepEqual(consumer.stableTags, [], repository);
    else
      assert.equal((consumer.stableTags as readonly unknown[]).includes(latest), true, repository);
    assert.equal(
      boolean(consumer.legacyReviewRecordPresent, "legacy review"),
      repository !== "lhajoosten/observabot",
    );
    if (consumer.config !== null) {
      const config = parseReleaseConfig(string(consumer.config, `${repository} config`));
      assert.equal(typeof config, "object");
    }
    if (consumer.sourceLock !== null) {
      const lock = string(consumer.sourceLock, `${repository} source lock`);
      const workflow = string(consumer.sourceWorkflow, `${repository} workflow`);
      const pin = /src:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([a-f0-9]{40})\//u.exec(workflow);
      assert.ok(pin?.[1] && pin[2], `${repository} workflow pin`);
      assert.equal(consistentSourceLock(lock, pin[1], pin[2]), true, repository);
      const parsed = record(JSON.parse(lock), `${repository} lock`);
      assert.equal(parsed.version, 1, repository);
    } else {
      assert.equal(
        string(consumer.sourceWorkflow, `${repository} workflow`).includes("src:"),
        false,
        repository,
      );
    }
  }
});

void test("Given GitHub flow captures, When inspected, Then releases, tags and landing evidence agree", async () => {
  const { data } = await fixture("github-flows.json");
  const repository = record(data.repository, "repository");
  assert.equal(repository.full_name, "lhajoosten/rolling-release");
  assert.equal(repository.default_branch, "main");
  assert.equal(repository.private, false);
  const releases = array(data.releases, "releases").map((value) => record(value, "release"));
  const tags = array(data.tags, "tags").map((value) => record(value, "tag"));
  const tagCommits = new Map(
    tags.map((tag) => [string(tag.name, "tag name"), string(tag.commitSha, "tag commit")]),
  );
  assert.ok(releases.length > 0);
  for (const release of releases) {
    const tag = string(release.tag_name, "release tag");
    assert.equal(release.draft, false, tag);
    assert.equal(release.prerelease, false, tag);
    assert.ok(fullSha(release.target_commitish), `${tag} target`);
    assert.equal(tagCommits.get(tag), release.target_commitish, tag);
    assert.match(
      string(release.body, "release body"),
      new RegExp(`^## ${tag.replaceAll(".", "\\.")}\\b`, "u"),
    );
  }
  const landing = record(data.releaseLandingCommit, "releaseLandingCommit");
  assert.ok(fullSha(landing.sha), "landing sha");
  assert.equal(landing.sha, tagCommits.get("v1.2.0"));
  assert.equal(array(landing.parents, "landing parents").length, 1);
  assert.match(string(landing.subject, "landing subject"), /#245/u);
  assert.equal(landing.verified, true);
  assert.equal(landing.signaturePresent, true);
  const files = array(landing.files, "landing files").map((value) => record(value, "landing file"));
  assert.deepEqual(
    files.map((file) => file.filename),
    [".rolling-release/review.json", "CHANGELOG.md", "package.json"],
  );
  const pulls = array(data.pullRequests, "pullRequests").map((value) =>
    record(value, "GitHub pull"),
  );
  assert.ok(pulls.length > 0);
  for (const pull of pulls) {
    assert.equal(pull.state, "closed", `#${String(pull.number)}`);
    assert.ok(Number.isSafeInteger(pull.number) && Number(pull.number) > 0);
    assert.ok(fullSha(pull.merge_commit_sha), `#${String(pull.number)} merge commit`);
    assert.ok(string(pull.title, "pull title").length > 0);
  }
  const commits = array(data.commits, "commits").map((value) => record(value, "commit"));
  assert.ok(commits.some((commit) => commit.sha === landing.sha));
  for (const commit of commits) {
    assert.ok(fullSha(commit.sha), "commit sha");
    assert.ok(array(commit.parents, "commit parents").every(fullSha), "commit parents");
    assert.ok(string(commit.subject, "commit subject").length > 0);
  }
});
