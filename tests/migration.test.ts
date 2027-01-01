import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { collectMigration, type MigrationPorts } from "../src/application/migration.ts";
import type {
  ForgeCapabilities,
  ForgeCommit,
  ForgePullRequest,
  ForgeRepository,
} from "../src/domain/forge/model.ts";
import type {
  LegacyLandingMapping,
  LegacyProposalObservation,
  LegacyReview,
} from "../src/domain/migration/model.ts";
import type { WorkspacePort } from "../src/ports/doctor.ts";
import type { ForgeContractPort } from "../src/ports/forge.ts";
import type {
  ReleaseGitCommit,
  ReleaseGitSnapshot,
  ReleaseGitTag,
  ReleasePlanGitPort,
} from "../src/ports/release-plan.ts";

const repository = "acme/widget";
const prior = "8".repeat(40);
const baseline = "a".repeat(40);
const head = "c".repeat(40);
const landing = "d".repeat(40);
const source = landing;
const tree = "e".repeat(40);
const historical = "# Changelog\n\n## v1.2.3\n\n- old\n";

function digest(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function gitCommit(
  sha: string,
  parents: readonly string[],
  subject = "feat(export): add CSV export",
): ReleaseGitCommit {
  return {
    sha,
    tree,
    parents,
    subject,
    authorName: "Fixture",
    authorEmail: "fixture@example.invalid",
  };
}

function forgeCommit(sha: string, parents: readonly string[]): ForgeCommit {
  return { repository, ...gitCommit(sha, parents) };
}

function nativePull(): ForgePullRequest {
  return {
    number: 41,
    state: "merged",
    draft: false,
    author: "alice",
    title: "custom title",
    body: "body",
    base: { repository, kind: "branch", name: "main", sha: baseline, tree: null },
    head: { repository, kind: "branch", name: "feature", sha: head, tree },
    mergeBase: { repository, kind: "branch", name: "main", sha: baseline, tree: null },
    landing: { sha: landing, tree, parents: [baseline] },
    originalCommits: [forgeCommit(head, [baseline])],
  };
}

function review(hash = digest(historical)): LegacyReview {
  return {
    schema: 1,
    provider: "source",
    producer: source,
    repository,
    branch: "main",
    baseline: prior,
    source: prior,
    previousVersion: "1.2.2",
    changes: [
      { number: 41, title: "feat(export): add CSV export", author: "alice", requiredAction: null },
    ],
    version: "1.2.3",
    files: [{ path: "CHANGELOG.md", sha256: hash }],
  };
}

function mapping(baselineMapping = false): LegacyLandingMapping {
  return {
    schema: 1,
    repository,
    pullRequest: 41,
    target: "main",
    baseline: baselineMapping,
    base: { ...gitCommit(baseline, [prior], "chore: baseline") },
    head: gitCommit(head, [baseline]),
    landing: { ...gitCommit(landing, [baseline]), subject: "chore(release): v1.3.0" },
    originals: [gitCommit(head, [baseline])],
  };
}

const capabilities: ForgeCapabilities = {
  readRepository: true,
  readPullRequests: true,
  readCommits: true,
  readReleases: true,
  createDraft: false,
  publishRelease: false,
  editPullRequest: false,
  closePullRequest: false,
  namespaceOperations: false,
};

interface FixtureOptions {
  readonly review?: LegacyReview | null;
  readonly observation?: LegacyProposalObservation | undefined;
  readonly mappings?: unknown;
  readonly startSha?: string | undefined;
  readonly tags?: ReleaseGitTag[] | undefined;
  readonly historical?: string | null;
  readonly native?: ForgePullRequest;
  readonly mixedFormat?: boolean;
}

function fixture(options: FixtureOptions = {}): MigrationPorts {
  const currentReview = options.review === undefined ? review() : options.review;
  const currentHistorical = options.historical === undefined ? historical : options.historical;
  const snapshot: ReleaseGitSnapshot = {
    ok: true,
    reason: null,
    objectFormat: "sha1",
    branch: "main",
    headSha: source,
    tags: options.tags ?? [
      { name: "v1.2.2", objectSha: prior, commitSha: prior, peeled: false },
      { name: "v1.2.3", objectSha: baseline, commitSha: baseline, peeled: false },
    ],
  };
  const commits = new Map<string, ReleaseGitCommit>([
    [baseline, gitCommit(baseline, [prior], "chore: baseline")],
    [head, gitCommit(head, [baseline])],
    [landing, { ...gitCommit(landing, [baseline]), subject: "chore(release): v1.3.0" }],
  ]);
  if (options.mixedFormat === true)
    commits.set(head, { ...gitCommit(head, [baseline]), tree: "f".repeat(64) });
  const git: ReleasePlanGitPort = {
    async readSnapshot() {
      return snapshot;
    },
    async readOriginRepository() {
      return repository;
    },
    async isAncestor() {
      return true;
    },
    async readFirstParentRange() {
      return [landing];
    },
    async readCommitRange() {
      return [];
    },
    async readCommit(sha) {
      return commits.get(sha) ?? null;
    },
    async readTrackedFile(_revision, path) {
      if (path === ".rolling-release/review.json") return JSON.stringify(currentReview);
      if (_revision === prior) return "previous bytes";
      return path === "CHANGELOG.md" ? currentHistorical : null;
    },
  };
  const metadata: ForgeRepository = {
    id: "repo",
    owner: "acme",
    name: "widget",
    visibility: "public",
    objectFormat: "sha1",
    defaultBranch: "main",
    archived: false,
    viewerCanAdminister: true,
    branches: ["main"],
  };
  const forge: ForgeContractPort = {
    kind: "source",
    supported: true,
    capabilities,
    async readRepository() {
      return { ok: true, value: metadata };
    },
    async readPullRequestPage() {
      return { ok: true, value: { items: [], next: null } };
    },
    async readPullRequest() {
      return { ok: true, value: options.native ?? nativePull() };
    },
    async readPullRequestCommits() {
      return { ok: true, value: [] };
    },
    async readCommit() {
      return { ok: false, reason: "invalid" };
    },
    async readReleasePage() {
      return {
        ok: true,
        value: {
          items:
            currentReview === null
              ? []
              : [
                  {
                    id: "release-id",
                    tag: "v1.2.3",
                    name: "v1.2.3",
                    targetOid: baseline,
                    draft: false,
                    prerelease: false,
                    body: "notes",
                  },
                ],
          next: null,
        },
      };
    },
    checkWrite() {
      return { allowed: false, reason: "unsupported" };
    },
  };
  const workspace: WorkspacePort = {
    async readConfig() {
      return "{}";
    },
    async readSourceEvidence() {
      return { workflows: [], lock: null };
    },
    async readLegacyReview() {
      return currentReview === null ? null : JSON.stringify(currentReview);
    },
    async hasLegacyReview() {
      return currentReview !== null;
    },
    async readManifests() {
      return [];
    },
  };
  return {
    repository,
    provider: "source",
    git,
    workspace,
    forge,
    observation: Object.hasOwn(options, "observation")
      ? options.observation
      : { state: "merged" as const, head, landing: baseline, published: true },
    mappings: options.mappings ?? [mapping()],
    ...(options.startSha === undefined ? {} : { startSha: options.startSha }),
  };
}

void test("M8 adopted legacy history produces a verified read-only report", async () => {
  const report = await collectMigration(fixture());
  assert.equal(report.status, "ready");
  assert.equal(report.baseline?.kind, "stable-tag");
  assert.equal(report.baseline?.reference, "v1.2.3");
  assert.equal(report.mappings.length, 1);
  assert.equal(report.historicalChangelog?.sha256, digest(historical));
  assert.deepEqual(report.blockers, []);
});

void test("M8 pending, retired, stale and unpublished proposal states stay distinct", async () => {
  const pending = await collectMigration(fixture({ observation: { state: "open" } }));
  assert.equal(pending.status, "pending");
  const retired = await collectMigration(fixture({ observation: { state: "closed" } }));
  assert.equal(retired.status, "retired");
  const stale = await collectMigration(fixture({ observation: { state: "stale" } }));
  assert.equal(stale.status, "blocked");
  assert.equal(stale.blockers[0]?.code, "LEGACY_PROPOSAL_STALE");
  const unpublished = await collectMigration(
    fixture({ observation: { state: "merged", landing, published: false } }),
  );
  assert.equal(unpublished.status, "blocked");
  assert.equal(unpublished.blockers[0]?.code, "LEGACY_PUBLICATION_MISSING");
  const unknown = await collectMigration(fixture({ observation: undefined }));
  assert.equal(unknown.status, "blocked");
  assert.equal(unknown.blockers[0]?.code, "LEGACY_PROPOSAL_UNKNOWN");
});

void test("M8 untagged adoption requires one explicit reachable baseline", async () => {
  const missing = await collectMigration(
    fixture({ review: null, observation: undefined, mappings: [], tags: [] }),
  );
  assert.equal(missing.status, "blocked");
  assert.equal(missing.blockers[0]?.code, "BASELINE_MISSING");

  const adopted = await collectMigration(
    fixture({ review: null, observation: undefined, mappings: [mapping(true)], tags: [] }),
  );
  assert.equal(adopted.status, "ready");
  assert.equal(adopted.baseline?.kind, "legacy-landing");
  assert.equal(adopted.baseline?.commitSha, baseline);

  const invalid = await collectMigration(
    fixture({ review: null, observation: undefined, mappings: [], startSha: "abc", tags: [] }),
  );
  assert.equal(invalid.status, "blocked");
  assert.equal(invalid.blockers[0]?.code, "EVIDENCE_INVALID");
});

void test("M8 conflicting mappings and historical hashes fail closed", async () => {
  const conflict = await collectMigration(
    fixture({ mappings: [{ ...mapping(), target: "v9.9.9" }] }),
  );
  assert.equal(conflict.status, "blocked");
  assert.equal(conflict.blockers[0]?.code, "LEGACY_LANDING_CONFLICT");

  const duplicate = await collectMigration(
    fixture({ mappings: [mapping(), { ...mapping(), target: "v9.9.9" }] }),
  );
  assert.equal(duplicate.status, "blocked");
  assert.equal(duplicate.blockers[0]?.code, "LEGACY_MAPPING_INVALID");

  const hash = await collectMigration(fixture({ review: review(digest("different")) }));
  assert.equal(hash.status, "blocked");
  assert.equal(hash.blockers[0]?.code, "LEGACY_CHANGELOG_CONFLICT");

  const missing = await collectMigration(fixture({ historical: null }));
  assert.equal(missing.status, "blocked");
  assert.equal(missing.blockers[0]?.code, "LEGACY_CHANGELOG_MISSING");

  const mixed = await collectMigration(fixture({ mixedFormat: true }));
  assert.equal(mixed.status, "blocked");
  assert.equal(mixed.blockers[0]?.code, "LEGACY_LANDING_MISSING");

  const versions = await collectMigration(
    fixture({ review: { ...review(), previousVersion: "1.3.0", version: "1.3.0" } }),
  );
  assert.equal(versions.status, "blocked");
  assert.equal(versions.blockers[0]?.code, "LEGACY_BASELINE_CONFLICT");

  const format = await collectMigration(
    fixture({ observation: { state: "merged", head: "f".repeat(64), landing, published: true } }),
  );
  assert.equal(format.status, "blocked");
  assert.equal(format.blockers[0]?.code, "OBJECT_FORMAT_MISMATCH");
});

void test("M8 the published flag alone cannot replace missing or contradictory native release and tag evidence", async () => {
  const noTag = fixture({
    tags: [{ name: "v1.2.2", objectSha: prior, commitSha: prior, peeled: false }],
  });
  for (const candidate of [
    noTag,
    {
      ...fixture(),
      forge: {
        ...fixture().forge,
        readReleasePage: async () => ({ ok: true as const, value: { items: [], next: null } }),
      },
    },
  ]) {
    const report = await collectMigration(candidate);
    assert.equal(report.status, "blocked");
    assert.equal(report.blockers[0]?.code, "LEGACY_PUBLICATION_MISSING");
  }
});

void test("M8 a valid review for a different repository cannot retire or adopt this stream", async () => {
  const report = await collectMigration(
    fixture({
      review: { ...review(), repository: "other/widget" },
      observation: { state: "closed" },
    }),
  );
  assert.equal(report.blockers[0]?.code, "REPOSITORY_MISMATCH");
});

void test("M8 a mapped boundary cannot silently override another requested start", async () => {
  const report = await collectMigration(
    fixture({
      review: null,
      observation: undefined,
      mappings: [mapping(true)],
      tags: [],
      startSha: head,
    }),
  );
  assert.equal(report.blockers[0]?.code, "LEGACY_BASELINE_CONFLICT");
});

void test("M8 native landing parents are ordered evidence and the final Git snapshot must still match", async () => {
  const changed = fixture({
    native: { ...nativePull(), landing: { sha: landing, tree, parents: [baseline, head] } },
  });
  const mismatch = await collectMigration(changed);
  assert.equal(mismatch.blockers[0]?.code, "LEGACY_LANDING_CONFLICT");
  const candidate = fixture();
  const initial = await candidate.git.readSnapshot();
  assert.equal(initial.ok, true);
  let reads = 0;
  const moved = await collectMigration({
    ...candidate,
    git: {
      ...candidate.git,
      readSnapshot: async () => (++reads === 1 ? initial : { ...initial, headSha: head }),
    },
  });
  assert.equal(moved.blockers[0]?.code, "SNAPSHOT_MISMATCH");
});
