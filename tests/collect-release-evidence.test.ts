import assert from "node:assert/strict";
import test from "node:test";

import { collectReleaseEvidence } from "../src/application/collect-release-evidence.ts";
import type {
  ForgeCapabilities,
  ForgeCommit,
  ForgePullRequest,
  ForgePullRequestSummary,
  ForgeRelease,
  ForgeRepository,
} from "../src/domain/forge/model.ts";
import { ReleaseEvidenceCollectionError } from "../src/domain/release-plan/evidence.ts";
import type { ReleasePlanBlockerCode } from "../src/domain/release-plan/model.ts";
import type { ForgeContractPort } from "../src/ports/forge.ts";
import type { ReleasePlanGitPort } from "../src/ports/release-plan.ts";

const repository = "acme/widget";
const baseline = "b".repeat(64);
const source = "c".repeat(64);
const head = "e".repeat(64);
const landing = "d".repeat(64);
const tree = "f".repeat(64);

function oid(value: number): string {
  return value.toString(16).padStart(64, "0");
}

const metadata: ForgeRepository = {
  id: "repo-id",
  owner: "acme",
  name: "widget",
  visibility: "public",
  objectFormat: "sha256",
  defaultBranch: "main",
  archived: false,
  viewerCanAdminister: true,
  branches: ["main"],
};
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

function original(sha: string, parents: readonly string[] = [baseline]): ForgeCommit {
  return {
    repository,
    sha,
    tree,
    parents,
    subject: "feat(export): add CSV export",
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
  };
}

function pull(number = 41, overrides: Partial<ForgePullRequest> = {}): ForgePullRequest {
  return {
    number,
    state: "merged",
    draft: false,
    author: "alice",
    title: "custom title",
    body: "",
    base: { repository, kind: "branch", name: "main", sha: baseline, tree: null },
    head: { repository, kind: "branch", name: "feature", sha: head, tree },
    mergeBase: { repository, kind: "branch", name: "main", sha: baseline, tree: null },
    landing: { sha: landing, tree, parents: [baseline] },
    originalCommits: [original(head)],
    ...overrides,
  };
}

function makeRelease(id: string, tag: string, targetOid: string): ForgeRelease {
  return {
    id,
    tag,
    name: tag,
    body: "notes",
    targetOid,
    draft: false,
    prerelease: false,
  };
}

function summary(detail: ForgePullRequest): ForgePullRequestSummary {
  return {
    number: detail.number,
    state: detail.state,
    draft: detail.draft,
    author: detail.author,
    base: { ...detail.base, tree: null },
    head: { ...detail.head, tree: null },
  };
}

function forgePort(
  details: readonly ForgePullRequest[],
  releases: readonly ForgeRelease[] = [],
  overrides: Partial<ForgeContractPort> = {},
): ForgeContractPort {
  return {
    kind: "source",
    supported: true,
    capabilities,
    async readRepository() {
      return { ok: true, value: metadata };
    },
    async readPullRequestPage() {
      return { ok: true, value: { items: details.map(summary), next: null } };
    },
    async readPullRequest(_repository, number) {
      const detail = details.find((item) => item.number === number);
      if (detail === undefined) return { ok: false, reason: "invalid" };
      return { ok: true, value: detail };
    },
    async readPullRequestCommits() {
      return { ok: false, reason: "invalid" };
    },
    async readCommit() {
      return { ok: false, reason: "invalid" };
    },
    async readReleasePage() {
      return { ok: true, value: { items: releases, next: null } };
    },
    checkWrite() {
      return { allowed: false, reason: "unsupported" };
    },
    ...overrides,
  };
}

function gitPort(overrides: Partial<ReleasePlanGitPort> = {}): ReleasePlanGitPort {
  return {
    async readSnapshot() {
      return {
        ok: true,
        reason: null,
        objectFormat: "sha256",
        branch: "main",
        headSha: source,
        tags: [{ name: "v1.2.3", objectSha: baseline, commitSha: baseline, peeled: false }],
      };
    },
    async readOriginRepository() {
      return repository;
    },
    async isAncestor() {
      return true;
    },
    async readFirstParentRange() {
      return [landing, source];
    },
    async readCommitRange() {
      return [];
    },
    async readCommit() {
      return null;
    },
    async readTrackedFile() {
      return null;
    },
    ...overrides,
  };
}

function ports(forge: ForgeContractPort, git: ReleasePlanGitPort = gitPort()) {
  return {
    repository,
    git,
    forge,
    clock: { now: () => new Date("2026-12-30T12:00:00Z") },
  };
}

function expectError(code: ReleasePlanBlockerCode) {
  return (error: unknown) => {
    assert.ok(error instanceof ReleaseEvidenceCollectionError);
    assert.equal(error.code, code);
    return true;
  };
}

void test("[RR-014] Given live Source evidence, When collected, Then identities and ordering are stable", async () => {
  const release: ForgeRelease = {
    id: "release-id",
    tag: "v1.2.3",
    name: "v1.2.3",
    body: "notes",
    targetOid: baseline,
    draft: false,
    prerelease: false,
  };
  const first = await collectReleaseEvidence(ports(forgePort([pull()], [release])));
  const second = await collectReleaseEvidence(ports(forgePort([pull()], [release])));
  assert.deepEqual(first, second);
  assert.equal(first.source, source);
  assert.equal(first.date, "2026-12-30");
  assert.equal(first.pullRequests[0]?.originalCommits[0]?.subject, "feat(export): add CSV export");
  assert.equal(first.publishedReleases[0]?.tag, "v1.2.3");
});

void test("[RR-016] Given paginated releases, When collected, Then all pages are consumed within the bound", async () => {
  const release: ForgeRelease = {
    id: "release-id",
    tag: "v1.2.3",
    name: "v1.2.3",
    body: "notes",
    targetOid: baseline,
    draft: false,
    prerelease: false,
  };
  let page = 0;
  const forge = forgePort([pull()], [], {
    async readReleasePage(query) {
      page++;
      if (page === 1) return { ok: true, value: { items: [], next: "cursor-1" } };
      assert.equal(query.cursor, "cursor-1");
      return { ok: true, value: { items: [release], next: null } };
    },
  });
  const evidence = await collectReleaseEvidence(ports(forge));
  assert.equal(evidence.publishedReleases.length, 1);
  assert.equal(page, 2);
});

void test("[RR-016] Given a repeated cursor or denied read, When collected, Then it fails with a typed blocker", async () => {
  const repeated = forgePort([pull()], [], {
    async readReleasePage() {
      return { ok: true, value: { items: [], next: "same-cursor" } };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(repeated)),
    expectError("FORGE_PAGINATION_INVALID"),
  );
  const denied = forgePort([pull()], [], {
    async readRepository() {
      return { ok: false, reason: "unauthenticated" };
    },
  });
  await assert.rejects(collectReleaseEvidence(ports(denied)), expectError("FORGE_UNAVAILABLE"));
});

void test("[RR-015] Given wrong base/head metadata or conflicting duplicates, When collected, Then it fails closed", async () => {
  const wrongBase = pull(41, {
    base: { repository, kind: "branch", name: "topic", sha: baseline, tree: null },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([wrongBase]))),
    expectError("ASSOCIATION_CONFLICT"),
  );
  const wrongHead = pull(41, { originalCommits: [original("1".repeat(64))] });
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([wrongHead]))),
    expectError("ASSOCIATION_CONFLICT"),
  );
  const conflicting = pull(41, {
    landing: { sha: "2".repeat(64), tree, parents: [baseline] },
  });
  let detailCall = 0;
  const duplicate = forgePort([pull(), conflicting], [], {
    async readPullRequest() {
      detailCall++;
      return { ok: true, value: detailCall === 1 ? pull() : conflicting };
    },
  });
  const duplicateGit = gitPort({
    async readFirstParentRange() {
      return ["2".repeat(64), landing, source];
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(duplicate, duplicateGit)),
    expectError("ASSOCIATION_AMBIGUOUS"),
  );
});

void test("[RR-018] Given 101 rapid native merges, When collected, Then every immutable landing is retained once", async () => {
  const details = Array.from({ length: 101 }, (_, index) => {
    const pullHead = oid(index + 1);
    const pullLanding = oid(index + 1000);
    return pull(41 + index, {
      head: { repository, kind: "branch", name: `feature-${index}`, sha: pullHead, tree },
      landing: { sha: pullLanding, tree, parents: [baseline] },
      originalCommits: [original(pullHead)],
    });
  });
  const git = gitPort({
    async readFirstParentRange() {
      return [
        ...details.flatMap((item) => (item.landing === null ? [] : [item.landing.sha])),
        source,
      ];
    },
  });
  const evidence = await collectReleaseEvidence(ports(forgePort(details), git));
  assert.equal(evidence.pullRequests.length, 101);
  assert.equal(new Set(evidence.pullRequests.flatMap((item) => item.landings)).size, 101);
});

void test("[RR-016] Given local Git and forge metadata failures, When collected, Then each boundary fails with its typed blocker", async () => {
  const failedSnapshot = gitPort({
    async readSnapshot() {
      return {
        ok: false,
        reason: "not-repository",
        objectFormat: null,
        branch: null,
        headSha: null,
        tags: [],
      };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([]), failedSnapshot)),
    expectError("GIT_UNAVAILABLE"),
  );
  const wrongOrigin = gitPort({
    async readOriginRepository() {
      return "other/widget";
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([]), wrongOrigin)),
    expectError("REPOSITORY_MISMATCH"),
  );
  const wrongFormat = forgePort([], [], {
    async readRepository() {
      return { ok: true, value: { ...metadata, objectFormat: "sha1" } };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(wrongFormat)),
    expectError("OBJECT_FORMAT_MISMATCH"),
  );
  const wrongBranch = forgePort([], [], {
    async readRepository() {
      return { ok: true, value: { ...metadata, defaultBranch: "topic" } };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(wrongBranch)),
    expectError("SNAPSHOT_MISMATCH"),
  );
  const unsupported = forgePort([], [], { supported: false });
  await assert.rejects(
    collectReleaseEvidence(ports(unsupported)),
    expectError("FORGE_UNAVAILABLE"),
  );
  const missingReads = forgePort([], [], {
    capabilities: { ...capabilities, readCommits: false },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(missingReads)),
    expectError("FORGE_UNAVAILABLE"),
  );
  const invalid = forgePort([], [], {
    async readRepository() {
      return { ok: false, reason: "invalid" };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(invalid)),
    expectError("FORGE_EVIDENCE_INVALID"),
  );
});

void test("[RR-016] Given bad cursors, conflicting releases, or duplicate landings, When collected, Then conflicts are not dropped", async () => {
  const badCursor = forgePort([], [], {
    async readReleasePage() {
      return { ok: true, value: { items: [], next: "bad cursor" } };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(badCursor)),
    expectError("FORGE_PAGINATION_INVALID"),
  );
  const release: ForgeRelease = {
    id: "release-id",
    tag: "v1.2.3",
    name: "v1.2.3",
    body: "notes",
    targetOid: baseline,
    draft: false,
    prerelease: false,
  };
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([], [release, { ...release, body: "changed" }]))),
    expectError("FORGE_EVIDENCE_INVALID"),
  );
  await assert.rejects(
    collectReleaseEvidence(
      ports(forgePort([], [release, { ...release, id: "other-release", targetOid: source }])),
    ),
    expectError("BASELINE_EVIDENCE_CONFLICT"),
  );
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([pull(41), pull(42)]))),
    expectError("ASSOCIATION_AMBIGUOUS"),
  );
});

void test("[RR-016] Given an invalid collection clock, When collection finishes, Then it fails instead of inventing a date", async () => {
  const invalidClockPorts = {
    ...ports(forgePort([])),
    clock: { now: () => new Date(Number.NaN) },
  };
  await assert.rejects(collectReleaseEvidence(invalidClockPorts), expectError("EVIDENCE_INVALID"));
});

void test("[RR-016] Given repeated PR cursors and multiple releases, When collected, Then pagination fails or ordering remains deterministic", async () => {
  const repeatedPulls = forgePort([], [], {
    async readPullRequestPage() {
      return { ok: true, value: { items: [], next: "same-cursor" } };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(repeatedPulls)),
    expectError("FORGE_PAGINATION_INVALID"),
  );

  const orderingGit = gitPort({
    async readSnapshot() {
      return {
        ok: true,
        reason: null,
        objectFormat: "sha256",
        branch: "main",
        headSha: source,
        tags: [
          { name: "v1.2.3", objectSha: baseline, commitSha: baseline, peeled: false },
          { name: "v1.3.0", objectSha: source, commitSha: source, peeled: false },
          { name: "v1.10.0", objectSha: head, commitSha: head, peeled: false },
        ],
      };
    },
    async readFirstParentRange() {
      return [source];
    },
  });
  const evidence = await collectReleaseEvidence(
    ports(
      forgePort(
        [],
        [
          makeRelease("third", "v1.3.0", source),
          makeRelease("first", "v1.2.3", baseline),
          makeRelease("second", "v1.10.0", head),
        ],
      ),
      orderingGit,
    ),
  );
  assert.deepEqual(
    evidence.publishedReleases.map((item) => item.tag),
    ["v1.10.0", "v1.2.3", "v1.3.0"],
  );
});

void test("[RR-016] Given exhausted or invalid collection limits, When bounded, Then collection stops with a typed error", async () => {
  const nextPage = forgePort([], [], {
    async readReleasePage() {
      return { ok: true, value: { items: [], next: "next-page" } };
    },
  });
  await assert.rejects(
    collectReleaseEvidence({ ...ports(nextPage), limits: { pages: 1 } }),
    expectError("FORGE_PAGINATION_INVALID"),
  );

  const releases = [makeRelease("one", "v1.0.0", baseline), makeRelease("two", "v2.0.0", source)];
  await assert.rejects(
    collectReleaseEvidence({ ...ports(forgePort([], releases)), limits: { records: 1 } }),
    expectError("FORGE_EVIDENCE_INVALID"),
  );

  const second = pull(42, {
    head: { repository, kind: "branch", name: "feature-2", sha: "1".repeat(64), tree },
    landing: { sha: "2".repeat(64), tree, parents: [baseline] },
    originalCommits: [original("1".repeat(64))],
  });
  const limitedGit = gitPort({
    async readFirstParentRange() {
      return ["2".repeat(64), landing, source];
    },
  });
  await assert.rejects(
    collectReleaseEvidence({
      ...ports(forgePort([pull(), second]), limitedGit),
      limits: { records: 1 },
    }),
    expectError("FORGE_EVIDENCE_INVALID"),
  );

  await assert.rejects(
    collectReleaseEvidence({ ...ports(forgePort([])), limits: { pages: 0 } }),
    expectError("EVIDENCE_INVALID"),
  );
});

void test("[M3 review] Given an unrelated PR outside the exact release range, When collected, Then it is not validated or included", async () => {
  const unrelated = pull(42, {
    base: { repository, kind: "branch", name: "v2-migration", sha: baseline, tree: null },
    landing: { sha: "9".repeat(64), tree, parents: [baseline] },
  });
  const evidence = await collectReleaseEvidence(ports(forgePort([pull(), unrelated])));
  assert.equal(evidence.pullRequests.length, 1);
  assert.equal(evidence.pullRequests[0]?.number, 41);
});

void test("[M3 review] Given conflicting immutable author observations, When collected, Then the conflict is rejected", async () => {
  const changed = forgePort([pull()], [], {
    async readPullRequestPage() {
      return { ok: true, value: { items: [summary(pull())], next: null } };
    },
    async readPullRequest() {
      return { ok: true, value: pull(41, { author: "bob" }) };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(changed)),
    expectError("ASSOCIATION_AMBIGUOUS"),
  );
});

void test("[M3 review] Given conflicting state observations, When collected, Then the conflict is rejected", async () => {
  const changed = forgePort([pull()], [], {
    async readPullRequestPage() {
      return { ok: true, value: { items: [summary(pull())], next: null } };
    },
    async readPullRequest() {
      return { ok: true, value: pull(41, { state: "open", landing: null }) };
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(changed)),
    expectError("ASSOCIATION_AMBIGUOUS"),
  );
});

void test("[M3 review] Given a malformed landing outside the range, When collected, Then it is not silently dropped", async () => {
  const malformed = pull(42, {
    landing: { sha: "not-an-oid", tree, parents: [baseline] },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([malformed]))),
    expectError("ASSOCIATION_CONFLICT"),
  );
});

void test("[M3 review] Given unrelated merged PRs beyond the record bound, When collected, Then collection stops", async () => {
  const first = pull(42, { landing: { sha: "8".repeat(64), tree, parents: [baseline] } });
  const second = pull(43, { landing: { sha: "9".repeat(64), tree, parents: [baseline] } });
  await assert.rejects(
    collectReleaseEvidence({
      ...ports(forgePort([first, second])),
      limits: { records: 1 },
    }),
    expectError("FORGE_EVIDENCE_INVALID"),
  );
});

void test("[M3 review] Given an incomplete or wrong-end range, When collected, Then it blocks", async () => {
  const wrongEnd = gitPort({
    async readFirstParentRange() {
      return [landing];
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([pull()]), wrongEnd)),
    expectError("ASSOCIATION_CONFLICT"),
  );
  const empty = gitPort({
    async readFirstParentRange() {
      return [];
    },
  });
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([pull()]), empty)),
    expectError("GIT_UNAVAILABLE"),
  );
});

void test("[M7] Given an unsupported provider, When collection starts, Then it fails before reading Git or the forge", async () => {
  await assert.rejects(
    collectReleaseEvidence(ports(forgePort([], [], { kind: "ado" }))),
    expectError("FORGE_UNAVAILABLE"),
  );
});

void test("M7 unavailable historical originals outside the release range cannot poison a new plan", async () => {
  const requests: number[] = [];
  const forge = forgePort([pull()], [], {
    async readPullRequestPage() {
      const items = [
        { ...summary(pull(42)), landingSha: oid(9) },
        { ...summary(pull()), landingSha: landing },
      ];
      return { ok: true, value: { items, next: null } };
    },
    async readPullRequest(_repository, number) {
      requests.push(number);
      return number === 41 ? { ok: true, value: pull() } : { ok: false, reason: "unavailable" };
    },
  });
  const evidence = await collectReleaseEvidence(ports(forge));
  assert.deepEqual(requests, [41]);
  assert.deepEqual(
    evidence.pullRequests.map((item) => item.number),
    [41],
  );
});
