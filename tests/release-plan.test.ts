import assert from "node:assert/strict";
import test from "node:test";

import { parseReleasePlanEvidence } from "../src/domain/release-plan/evidence.ts";
import {
  canonicalJson,
  compareVersions,
  escapeLiteral,
  isValidAuthor,
  nextVersion,
  parseConventionalSubject,
  parseStableVersion,
  renderReleaseNotes,
} from "../src/domain/release-plan/planner.ts";
import { planRelease } from "../src/application/plan-release.ts";
import type { ReleasePlanGitPort, ReleasePlanPorts } from "../src/ports/release-plan.ts";

const repository = "acme/widget";
const producer = "a".repeat(64);
const source = "c".repeat(64);
const baseline = "b".repeat(64);
const landing = source;
const head = "e".repeat(64);
const tree = "f".repeat(64);
const date = "2026-12-30";

function commit(sha: string, parents: readonly string[] = [], subject = "chore: seed") {
  return {
    sha,
    tree,
    parents,
    subject,
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
  };
}

function evidence(overrides: Record<string, unknown> = {}) {
  return {
    schema: 1,
    repository,
    provider: "source",
    releaseBranch: "main",
    producer,
    source,
    date,
    publishedReleases: [],
    pullRequests: [
      {
        number: 41,
        state: "merged",
        commitCount: 1,
        base: { repository, ref: "main", sha: baseline },
        head: { repository, ref: "feature", sha: head, tree },
        landingKind: "squash",
        landings: [landing],
        originalCommits: [
          {
            sha: head,
            subject: "feat(export): add CSV export",
            author: "alice",
            gitAuthor: { name: "Alice Example", email: "alice@example.invalid" },
            parents: [baseline],
            tree,
            corroboration: { kind: "local-git" },
          },
        ],
        requiredAction: null,
      },
    ],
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
        tags: [],
      };
    },
    async readOriginRepository() {
      return repository;
    },
    async isAncestor(left, right) {
      return left === right || left === baseline;
    },
    async readFirstParentRange() {
      return [landing];
    },
    async readCommitRange() {
      return [head];
    },
    async readCommit(sha) {
      if (sha === baseline) return commit(baseline, [], "chore: baseline");
      if (sha === landing) return commit(landing, [baseline], "feat(export): custom landing");
      if (sha === head) return commit(head, [baseline], "feat(export): add CSV export");
      if (sha === source) return commit(source, [landing], "chore: seed");
      return null;
    },
    async readTrackedFile(revision, path) {
      assert.equal(revision, source);
      return path === ".rolling-release/config.json"
        ? JSON.stringify({ startSha: baseline })
        : null;
    },
    ...overrides,
  };
}

function ports(overrides: Partial<ReleasePlanPorts> = {}): ReleasePlanPorts {
  return {
    repository,
    provider: "source",
    git: gitPort(),
    async readEvidence() {
      return evidence();
    },
    ...overrides,
  };
}

void test("Given reviewed SHA-256 evidence, When the plan runs, Then it plans the first release deterministically", async () => {
  const first = await planRelease(ports());
  const second = await planRelease(ports());

  assert.equal(first.status, "planned");
  if (first.status !== "planned") return;
  assert.equal(first.version, "0.1.0");
  assert.equal(first.repository, repository);
  assert.equal(first.baseline?.kind, "start-sha");
  assert.deepEqual(first.blockers, []);
  assert.ok(first.notes.startsWith(`## Release: v0.1.0 - (${date})\n`));
  assert.match(first.notes, /^### Summary$/mu);
  assert.match(first.notes, /^### What changed$/mu);
  assert.match(first.notes, /^#### Features$/mu);
  assert.match(first.notes, /feat\(export\): add CSV export/u);
  assert.match(first.notes, /https:\/\/source\.tanstack\.com\/@acme\/widget\/pull\/41/u);
  assert.match(first.notes, /by \[@alice\]\(https:\/\/source\.tanstack\.com\/@alice\)/u);
  assert.equal(first.digest, second.digest);
  assert.deepEqual(first, second);
});

void test("Given no stable tag and no reviewed start, When the plan runs, Then it blocks", async () => {
  const result = await planRelease(
    ports({
      git: gitPort({
        async readTrackedFile(revision) {
          assert.equal(revision, source);
          return null;
        },
        async readSnapshot() {
          return {
            ok: true,
            reason: null,
            objectFormat: "sha256",
            branch: "main",
            headSha: source,
            tags: [],
          };
        },
      }),
    }),
  );

  assert.equal(result.status, "blocked");
  if (result.status !== "blocked") return;
  assert.deepEqual(
    result.blockers.map((blocker) => blocker.code),
    ["BASELINE_MISSING"],
  );
});

void test("Given duplicate evidence, When replayed, Then identity is deduplicated without changing bytes", async () => {
  const duplicated = evidence();
  const original = duplicated.pullRequests[0];
  assert.ok(original);
  const result = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...duplicated,
          pullRequests: [original, original],
        };
      },
    }),
  );

  assert.equal(result.status, "planned");
  if (result.status !== "planned") return;
  assert.equal(result.changes.length, 1);
  assert.equal(result.notes?.match(/^- .*add CSV export/gmu)?.length, 1);
});

void test("Given unknown conventional classification, When the plan runs, Then it blocks without inferring impact", async () => {
  const invalid = evidence();
  const pull = invalid.pullRequests[0];
  const original = pull?.originalCommits[0];
  assert.ok(pull);
  assert.ok(original);
  const result = await planRelease(
    ports({
      git: gitPort({
        async readCommit(sha) {
          if (sha === head) return commit(head, [baseline], "improve(export): make things better");
          if (sha === source) return commit(source, [baseline], "feat(export): add CSV export");
          return null;
        },
      }),
      async readEvidence() {
        return {
          ...invalid,
          pullRequests: [
            {
              ...pull,
              originalCommits: [
                {
                  ...original,
                  subject: "improve(export): make things better",
                },
              ],
            },
          ],
        };
      },
    }),
  );

  assert.equal(result.status, "blocked");
  if (result.status !== "blocked") return;
  assert.deepEqual(
    result.blockers.map((blocker) => blocker.code),
    ["CLASSIFICATION_UNKNOWN"],
  );
});

void test("Given malformed evidence, When decoded, Then it fails closed", () => {
  const valid = evidence();
  const pull = valid.pullRequests[0];
  assert.ok(pull);
  const invalid: readonly [string, unknown, RegExp][] = [
    ["schema", { ...valid, schema: 2 }, /schema/u],
    ["repository", { ...valid, repository: "../widget" }, /repository/u],
    ["date", { ...valid, date: "2026-02-30" }, /calendar/u],
    ["state", { ...valid, pullRequests: [{ ...pull, state: "open" }] }, /state/u],
    [
      "landing kind",
      { ...valid, pullRequests: [{ ...pull, landingKind: "cherry" }] },
      /landingKind/u,
    ],
    [
      "duplicate landing",
      { ...valid, pullRequests: [{ ...pull, landings: [source, source] }] },
      /duplicate/u,
    ],
    [
      "empty originals",
      { ...valid, pullRequests: [{ ...pull, originalCommits: [] }] },
      /originalCommits/u,
    ],
    [
      "short OID",
      { ...valid, pullRequests: [{ ...pull, landings: ["abc123"] }] },
      /full Git object ID/u,
    ],
    [
      "contradictory duplicate",
      {
        ...valid,
        pullRequests: [pull, { ...pull, requiredAction: "Restart the worker." }],
      },
      /contradictory/u,
    ],
    ["unknown field", { ...valid, extra: true }, /unknown fields/u],
    ["null evidence", null, /must be an object/u],
    ["array evidence", [], /must be an object/u],
    ["string evidence", "evidence", /must be an object/u],
    ["date format", { ...valid, date: "2026-1-1" }, /YYYY-MM-DD/u],
    ["provider", { ...valid, provider: "ado" }, /provider/u],
    ["release branch", { ...valid, releaseBranch: "trunk" }, /releaseBranch/u],
    ["published array", { ...valid, publishedReleases: {} }, /publishedReleases/u],
    ["pull array", { ...valid, pullRequests: {} }, /pullRequests/u],
    ["pull number", { ...valid, pullRequests: [{ ...pull, number: 0 }] }, /positive integer/u],
    [
      "base repository",
      { ...valid, pullRequests: [{ ...pull, base: { ...pull.base, repository: "../x" } }] },
      /repository/u,
    ],
    [
      "original array",
      { ...valid, pullRequests: [{ ...pull, originalCommits: {} }] },
      /originalCommits/u,
    ],
    [
      "published boolean",
      {
        ...valid,
        publishedReleases: [
          { tag: "v1.2.3", targetOid: source, draft: "false", prerelease: false },
        ],
      },
      /boolean/u,
    ],
    ["producer", { ...valid, producer: "short" }, /full Git object ID/u],
    ["commit count", { ...valid, pullRequests: [{ ...pull, commitCount: 2 }] }, /commitCount/u],
    [
      "Git author",
      {
        ...valid,
        pullRequests: [
          {
            ...pull,
            originalCommits: [
              {
                ...pull.originalCommits[0],
                gitAuthor: { name: "Alice", email: "" },
              },
            ],
          },
        ],
      },
      /gitAuthor/u,
    ],
    [
      "corroboration kind",
      {
        ...valid,
        pullRequests: [
          {
            ...pull,
            originalCommits: [
              {
                ...pull.originalCommits[0],
                corroboration: { kind: "trusted" },
              },
            ],
          },
        ],
      },
      /corroboration/u,
    ],
    [
      "captured object",
      {
        ...valid,
        pullRequests: [
          {
            ...pull,
            originalCommits: [
              {
                ...pull.originalCommits[0],
                corroboration: {
                  kind: "captured",
                  capturedAt: "2026-12-30T12:00:00Z",
                  repository,
                  commitObject: "ABCDEF",
                },
              },
            ],
          },
        ],
      },
      /commitObject/u,
    ],
    [
      "capture time",
      {
        ...valid,
        pullRequests: [
          {
            ...pull,
            originalCommits: [
              {
                ...pull.originalCommits[0],
                corroboration: {
                  kind: "captured",
                  capturedAt: "2026-12-30 12:00:00",
                  repository,
                  commitObject: "61",
                },
              },
            ],
          },
        ],
      },
      /capturedAt/u,
    ],
  ];
  for (const [label, value, pattern] of invalid)
    assert.throws(() => parseReleasePlanEvidence(value), pattern, label);
  assert.throws(
    () =>
      parseReleasePlanEvidence({
        ...valid,
        publishedReleases: [{ tag: "v1.2.3", targetOid: "short", draft: false, prerelease: false }],
      }),
    /full Git object ID/u,
  );
  assert.throws(
    () =>
      parseReleasePlanEvidence({
        ...valid,
        pullRequests: [{ ...pull, requiredAction: "  " }],
      }),
    /requiredAction/u,
  );
});

void test("Given historical changelog bytes, When the plan runs, Then they are preserved exactly", async () => {
  const olderRelease = "## v1.2.3\r\n\r\n- Released.\r\n";
  const introduction = "# Changelog\r\n\r\nChanges are listed newest first.\r\n\r\n";
  const historical = introduction + olderRelease;
  const result = await planRelease(
    ports({
      git: gitPort({
        async readTrackedFile(revision, path) {
          assert.equal(revision, source);
          if (path === "CHANGELOG.md") return historical;
          return JSON.stringify({ startSha: baseline });
        },
      }),
    }),
  );

  assert.equal(result.status, "planned");
  if (result.status !== "planned") return;
  assert.ok(result.changelog.endsWith(olderRelease));
  assert.ok(result.changelog.startsWith(introduction + "## Release: v0.1.0 - (2026-12-30)\r\n"));
  assert.match(result.changelog, /### Summary\r\n/u);
  assert.match(result.changelog, /### What changed\r\n/u);
  assert.doesNotMatch(result.changelog, /Full changelog/u);
});

void test("Given supported conventional subjects, When classified, Then impact and section are exact", () => {
  const cases = [
    ["feat(api): add", "features", 2, false],
    ["fix(api): repair", "bugfixes", 1, false],
    ["perf(api): speed up", "maintenance", 1, false],
    ["revert: undo", "bugfixes", 1, false],
    ["docs: explain", "documentation", 0, false],
    ["chore: update", "maintenance", 0, false],
    ["feat(api)!: break", "features", 3, true],
  ] as const;
  for (const [subject, section, bump, breaking] of cases) {
    const parsed = parseConventionalSubject(subject);
    assert.ok(parsed, subject);
    assert.equal(parsed.section, section);
    assert.equal(parsed.bump, bump);
    assert.equal(parsed.breaking, breaking);
  }
  assert.equal(parseConventionalSubject("improve(api): make better"), null);
  assert.equal(parseConventionalSubject("feat(api): ..."), null);
  assert.equal(parseConventionalSubject("feat(api):\u0007add"), null);
  assert.equal(parseStableVersion("01.2.3"), null);
});

void test("Given baseline and impact, When versioned, Then SemVer and target major are exact", () => {
  const stable = parseStableVersion("1.2.3");
  const preOne = parseStableVersion("0.4.7");
  const bootstrap = parseStableVersion("0.13.0");
  assert.ok(stable);
  assert.ok(preOne);
  assert.ok(bootstrap);
  assert.equal(nextVersion(stable, 2, undefined), "1.3.0");
  assert.equal(nextVersion(stable, 1, undefined), "1.2.4");
  assert.equal(nextVersion(stable, 3, undefined), "2.0.0");
  assert.equal(nextVersion(preOne, 3, undefined), "0.5.0");
  assert.equal(nextVersion(null, 2, undefined), "0.1.0");
  assert.equal(nextVersion(bootstrap, 0, 1), "1.0.0");
  assert.equal(nextVersion(stable, 0, 1), null);
  assert.throws(() => nextVersion(stable, 0, 3), /skip a major/u);
  const same = parseStableVersion("1.2.3");
  assert.ok(same);
  assert.equal(compareVersions(stable, same), 0);
});

void test("Given a native merge landing, When planned, Then side-history evidence is accepted once", async () => {
  const mergeHead = head;
  const result = await planRelease(
    ports({
      async readEvidence() {
        const pull = evidence().pullRequests[0];
        assert.ok(pull);
        return {
          ...evidence(),
          pullRequests: [
            {
              ...pull,
              landingKind: "merge",
              head: { ...pull.head, sha: mergeHead },
              landings: [source],
              originalCommits: [
                {
                  ...pull.originalCommits[0],
                  sha: mergeHead,
                  parents: [baseline],
                },
              ],
            },
          ],
        };
      },
      git: gitPort({
        async readFirstParentRange() {
          return [source];
        },
        async readCommit(sha) {
          if (sha === source)
            return commit(source, [baseline, mergeHead], "Merge pull request #41");
          if (sha === mergeHead)
            return commit(mergeHead, [baseline], "feat(export): add CSV export");
          return null;
        },
      }),
    }),
  );

  assert.equal(result.status, "planned");
  if (result.status !== "planned") return;
  assert.equal(result.changes.length, 1);
  assert.equal(result.version, "0.1.0");
});

void test("Given stacked squash landings, When planned, Then each PR keeps its exact consecutive landing", async () => {
  const firstLanding = "1".repeat(64);
  const firstHead = "2".repeat(64);
  const secondHead = "3".repeat(64);
  const result = await planRelease(
    ports({
      async readEvidence() {
        const pull = evidence().pullRequests[0];
        assert.ok(pull);
        return {
          ...evidence(),
          pullRequests: [
            {
              ...pull,
              number: 41,
              landingKind: "stacked-squash",
              head: { ...pull.head, ref: "feature-41", sha: firstHead },
              landings: [firstLanding],
              originalCommits: [
                {
                  ...pull.originalCommits[0],
                  sha: firstHead,
                  subject: "feat: first",
                  parents: [baseline],
                },
              ],
            },
            {
              ...pull,
              number: 42,
              landingKind: "stacked-squash",
              base: { repository, ref: "feature-41", sha: firstHead },
              head: { ...pull.head, ref: "feature-42", sha: secondHead },
              landings: [source],
              originalCommits: [
                {
                  ...pull.originalCommits[0],
                  sha: secondHead,
                  subject: "feat: second",
                  parents: [firstHead],
                },
              ],
            },
          ],
        };
      },
      git: gitPort({
        async readFirstParentRange() {
          return [firstLanding, source];
        },
        async readCommitRange(from) {
          return from === baseline ? [firstHead] : [secondHead];
        },
        async readCommit(sha) {
          if (sha === firstLanding) return commit(firstLanding, [baseline], "feat: first");
          if (sha === source) return commit(source, [firstLanding], "feat: second");
          if (sha === firstHead) return commit(firstHead, [baseline], "feat: first");
          if (sha === secondHead) return commit(secondHead, [firstHead], "feat: second");
          return null;
        },
      }),
    }),
  );

  assert.equal(result.status, "planned", JSON.stringify(result, null, 2));
  if (result.status !== "planned") return;
  assert.deepEqual(
    result.changes.map((change) => change.pullRequest),
    [41, 42],
  );
});

void test("[M3 review] Given an explicit stack with a mismatched preceding head, When planned, Then it blocks", async () => {
  const firstLanding = "1".repeat(64);
  const firstHead = "2".repeat(64);
  const secondHead = "3".repeat(64);
  const result = await planRelease(
    ports({
      async readEvidence() {
        const pull = evidence().pullRequests[0];
        assert.ok(pull);
        return {
          ...evidence(),
          pullRequests: [
            {
              ...pull,
              number: 41,
              landingKind: "stacked-squash",
              head: { ...pull.head, ref: "feature-41", sha: firstHead },
              landings: [firstLanding],
              originalCommits: [
                {
                  ...pull.originalCommits[0],
                  sha: firstHead,
                  subject: "feat: first",
                  parents: [baseline],
                },
              ],
            },
            {
              ...pull,
              number: 42,
              landingKind: "stacked-squash",
              base: { repository, ref: "main", sha: baseline },
              head: { ...pull.head, ref: "feature-42", sha: secondHead },
              landings: [source],
              originalCommits: [
                {
                  ...pull.originalCommits[0],
                  sha: secondHead,
                  subject: "feat: second",
                  parents: [baseline],
                },
              ],
            },
          ],
        };
      },
      git: gitPort({
        async readFirstParentRange() {
          return [firstLanding, source];
        },
        async readCommitRange(from, to) {
          if (from === baseline && to === firstHead) return [firstHead];
          if (from === baseline && to === secondHead) return [secondHead];
          return [];
        },
        async readCommit(sha) {
          if (sha === firstLanding) return commit(firstLanding, [baseline], "feat: first");
          if (sha === source) return commit(source, [firstLanding], "feat: second");
          if (sha === firstHead) return commit(firstHead, [baseline], "feat: first");
          if (sha === secondHead) return commit(secondHead, [baseline], "feat: second");
          return null;
        },
      }),
    }),
  );
  assert.equal(result.status, "blocked", JSON.stringify(result, null, 2));
  assert.equal(result.blockers[0]?.code, "ASSOCIATION_CONFLICT");
});

void test("Given a supported rebase mapping, When planned, Then every rebased landing is included once", async () => {
  const firstLanding = "1".repeat(64);
  const firstHead = "2".repeat(64);
  const secondHead = "3".repeat(64);
  const result = await planRelease(
    ports({
      async readEvidence() {
        const pull = evidence().pullRequests[0];
        assert.ok(pull);
        return {
          ...evidence(),
          pullRequests: [
            {
              ...pull,
              commitCount: 2,
              landingKind: "rebase",
              head: { ...pull.head, sha: secondHead },
              landings: [firstLanding, source],
              originalCommits: [
                {
                  ...pull.originalCommits[0],
                  sha: firstHead,
                  subject: "feat: first",
                  parents: [baseline],
                },
                {
                  ...pull.originalCommits[0],
                  sha: secondHead,
                  subject: "feat: second",
                  parents: [firstHead],
                },
              ],
            },
          ],
        };
      },
      git: gitPort({
        async readFirstParentRange() {
          return [firstLanding, source];
        },
        async readCommit(sha) {
          if (sha === firstLanding) return commit(firstLanding, [baseline], "feat: first");
          if (sha === source) return commit(source, [firstLanding], "feat: second");
          if (sha === firstHead) return commit(firstHead, [baseline], "feat: first");
          if (sha === secondHead) return commit(secondHead, [firstHead], "feat: second");
          return null;
        },
      }),
    }),
  );

  assert.equal(result.status, "planned", JSON.stringify(result, null, 2));
  if (result.status !== "planned") return;
  assert.equal(result.changes.length, 2);
});

void test("Given missing, ambiguous or duplicated association, When planned, Then it blocks with a typed reason", async () => {
  const firstLanding = "1".repeat(64);
  const basePull = evidence().pullRequests[0];
  assert.ok(basePull);
  const commits = gitPort({
    async readFirstParentRange() {
      return [firstLanding, source];
    },
    async readCommit(sha) {
      if (sha === firstLanding) return commit(firstLanding, [baseline], "feat: first");
      if (sha === source) return commit(source, [firstLanding], "feat: second");
      if (sha === head) return commit(head, [baseline], "feat(export): add CSV export");
      return null;
    },
  });

  const missing = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...evidence(),
          pullRequests: [
            {
              ...basePull,
              landings: [firstLanding],
              originalCommits: [{ ...basePull.originalCommits[0], sha: "2".repeat(64) }],
            },
          ],
        };
      },
      git: commits,
    }),
  );
  assert.equal(missing.status, "blocked");
  if (missing.status === "blocked")
    assert.deepEqual(
      missing.blockers.map((blocker) => blocker.code),
      ["ASSOCIATION_MISSING"],
    );

  const ambiguous = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...evidence(),
          pullRequests: [
            { ...basePull, number: 41, landings: [source] },
            { ...basePull, number: 42, landings: [source] },
          ],
        };
      },
      git: gitPort({
        async readFirstParentRange() {
          return [source];
        },
        async readCommit(sha) {
          return sha === source ? commit(source, [baseline], "feat: one") : null;
        },
      }),
    }),
  );
  assert.equal(ambiguous.status, "blocked");
  if (ambiguous.status === "blocked")
    assert.deepEqual(
      ambiguous.blockers.map((blocker) => blocker.code),
      ["ASSOCIATION_AMBIGUOUS"],
    );

  const duplicatedOriginal = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...evidence(),
          pullRequests: [
            { ...basePull, number: 41, landings: [firstLanding] },
            { ...basePull, number: 42, landings: [source] },
          ],
        };
      },
      git: commits,
    }),
  );
  assert.equal(duplicatedOriginal.status, "blocked");
  if (duplicatedOriginal.status === "blocked")
    assert.deepEqual(
      duplicatedOriginal.blockers.map((blocker) => blocker.code),
      ["ASSOCIATION_AMBIGUOUS"],
    );
});

void test("Given exact repository or object-format evidence, When planned, Then mismatches block", async () => {
  const wrongRepository = await planRelease(
    ports({
      async readEvidence() {
        return { ...evidence(), repository: "other/widget" };
      },
    }),
  );
  assert.equal(wrongRepository.status, "blocked");
  if (wrongRepository.status === "blocked")
    assert.deepEqual(
      wrongRepository.blockers.map((blocker) => blocker.code),
      ["REPOSITORY_MISMATCH"],
    );

  const sha1Source = "a".repeat(40);
  const mixedFormat = await planRelease(
    ports({
      async readEvidence() {
        return { ...evidence(), source: sha1Source };
      },
      git: gitPort({
        async readSnapshot() {
          return {
            ok: true,
            reason: null,
            objectFormat: "sha256",
            branch: "main",
            headSha: sha1Source,
            tags: [],
          };
        },
        async readFirstParentRange() {
          return [sha1Source];
        },
        async readCommit(sha) {
          return sha === sha1Source
            ? {
                sha,
                tree: "f".repeat(64),
                parents: [baseline],
                subject: "feat: one",
                authorName: "Alice Example",
                authorEmail: "alice@example.invalid",
              }
            : null;
        },
      }),
    }),
  );
  assert.equal(mixedFormat.status, "blocked");
  if (mixedFormat.status === "blocked")
    assert.deepEqual(
      mixedFormat.blockers.map((blocker) => blocker.code),
      ["OBJECT_FORMAT_MISMATCH"],
    );
});

void test("Given stable tags, When planned, Then the highest reachable tag wins and an empty range is no-release", async () => {
  const result = await planRelease(
    ports({
      async readEvidence() {
        return { ...evidence(), pullRequests: [] };
      },
      git: gitPort({
        async readSnapshot() {
          return {
            ok: true,
            reason: null,
            objectFormat: "sha256",
            branch: "main",
            headSha: source,
            tags: [
              { name: "v1.2.3", objectSha: baseline, commitSha: baseline, peeled: false },
              { name: "v1.10.0", objectSha: source, commitSha: source, peeled: false },
            ],
          };
        },
        async isAncestor(left, right) {
          return left === right || (left === baseline && right === source);
        },
        async readFirstParentRange() {
          return [];
        },
      }),
    }),
  );

  assert.equal(result.status, "no-release");
  assert.equal(result.baseline?.reference, "v1.10.0");
});

void test("Given conflicting published records, When planned, Then the baseline blocks", async () => {
  const result = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...evidence(),
          publishedReleases: [
            { tag: "v1.2.3", targetOid: "d".repeat(64), draft: false, prerelease: false },
          ],
        };
      },
      git: gitPort({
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
      }),
    }),
  );

  assert.equal(result.status, "blocked");
  if (result.status === "blocked")
    assert.deepEqual(
      result.blockers.map((blocker) => blocker.code),
      ["BASELINE_EVIDENCE_CONFLICT"],
    );
});

void test("Given maintenance-only evidence, When planned, Then it is pending unless target major is reviewed", async () => {
  const docs = await planRelease(
    ports({
      git: gitPort({
        async readCommit(sha) {
          if (sha === head) return commit(head, [baseline], "docs: explain exports");
          if (sha === source) return commit(source, [baseline], "feat(export): add CSV export");
          return null;
        },
      }),
      async readEvidence() {
        const pull = evidence().pullRequests[0];
        assert.ok(pull);
        return {
          ...evidence(),
          pullRequests: [
            {
              ...pull,
              originalCommits: [{ ...pull.originalCommits[0], subject: "docs: explain exports" }],
            },
          ],
        };
      },
    }),
  );
  assert.equal(docs.status, "pending");

  const targeted = await planRelease(
    ports({
      async readEvidence() {
        const pull = evidence().pullRequests[0];
        assert.ok(pull);
        return {
          ...evidence(),
          pullRequests: [
            {
              ...pull,
              originalCommits: [{ ...pull.originalCommits[0], subject: "docs: explain exports" }],
            },
          ],
        };
      },
      git: gitPort({
        async readTrackedFile(revision, path) {
          assert.equal(revision, source);
          return path === ".rolling-release/config.json"
            ? JSON.stringify({ targetMajor: 1 })
            : null;
        },
        async readCommit(sha) {
          if (sha === head) return commit(head, [baseline], "docs: explain exports");
          if (sha === source) return commit(source, [baseline], "feat(export): add CSV export");
          return null;
        },
        async readSnapshot() {
          return {
            ok: true,
            reason: null,
            objectFormat: "sha256",
            branch: "main",
            headSha: source,
            tags: [{ name: "v0.13.0", objectSha: baseline, commitSha: baseline, peeled: false }],
          };
        },
      }),
    }),
  );
  assert.equal(targeted.status, "planned");
  if (targeted.status === "planned") assert.equal(targeted.version, "1.0.0");
});

void test("Given untrusted literal content, When notes render, Then Markdown structure is escaped", async () => {
  const untrustedSubject = "feat: <img src=x onerror=alert(1)> [x](y)";
  const result = await planRelease(
    ports({
      git: gitPort({
        async readCommit(sha) {
          if (sha === head) return commit(head, [baseline], untrustedSubject);
          if (sha === source) return commit(source, [baseline], "feat(export): add CSV export");
          return null;
        },
      }),
      async readEvidence() {
        const pull = evidence().pullRequests[0];
        assert.ok(pull);
        return {
          ...evidence(),
          pullRequests: [
            {
              ...pull,
              originalCommits: [
                {
                  ...pull.originalCommits[0],
                  subject: untrustedSubject,
                },
              ],
              requiredAction: "<script>restart</script>",
            },
          ],
        };
      },
    }),
  );

  assert.equal(result.status, "planned");
  if (result.status !== "planned") return;
  assert.doesNotMatch(result.notes, /<img|<script|\[x\]\(y\)/u);
  assert.match(result.notes, /&#60;img/u);
  assert.match(result.notes, /&#60;script&#62;/u);
  assert.match(result.notes, /## Required actions/u);
});

void test("Given PR title or body fields, When decoded, Then they are rejected as non-evidence", () => {
  const valid = evidence();
  const pull = valid.pullRequests[0];
  assert.ok(pull);
  assert.throws(
    () => parseReleasePlanEvidence({ ...valid, pullRequests: [{ ...pull, title: "feat: x" }] }),
    /unknown fields/u,
  );
  assert.throws(
    () => parseReleasePlanEvidence({ ...valid, pullRequests: [{ ...pull, body: "feat: x" }] }),
    /unknown fields/u,
  );
});

async function blockedCodes(input: ReleasePlanPorts): Promise<readonly string[]> {
  const result = await planRelease(input);
  assert.equal(result.status, "blocked");
  if (result.status !== "blocked") return [];
  return result.blockers.map((blocker) => blocker.code);
}

void test("Given unavailable or contradictory inputs, When planned, Then every boundary fails closed", async () => {
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readTrackedFile(revision, path) {
            assert.equal(revision, source);
            return path === ".rolling-release/config.json" ? "{" : null;
          },
        }),
      }),
    ),
    ["CONFIG_INVALID"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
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
        }),
      }),
    ),
    ["GIT_UNAVAILABLE"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readSnapshot() {
            return {
              ok: true,
              reason: null,
              objectFormat: "sha256",
              branch: "main",
              headSha: "d".repeat(64),
              tags: [],
            };
          },
        }),
      }),
    ),
    ["SNAPSHOT_MISMATCH"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readTrackedFile(revision, path) {
            assert.equal(revision, source);
            if (path === "CHANGELOG.md") throw new Error("unreadable");
            return null;
          },
        }),
      }),
    ),
    ["EVIDENCE_INVALID"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readFirstParentRange() {
            return null;
          },
        }),
      }),
    ),
    ["GIT_UNAVAILABLE"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readFirstParentRange() {
            return [baseline];
          },
        }),
      }),
    ),
    ["ASSOCIATION_CONFLICT"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readTrackedFile(revision, path) {
            assert.equal(revision, source);
            return path === ".rolling-release/config.json"
              ? JSON.stringify({ startSha: baseline, targetMajor: 3 })
              : null;
          },
        }),
      }),
    ),
    ["TARGET_MAJOR_INVALID"],
  );
});

void test("Given wrapper or unattributed originals, When planned, Then they block", async () => {
  const basePull = evidence().pullRequests[0];
  assert.ok(basePull);
  const original = basePull.originalCommits[0];
  assert.ok(original);

  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readCommit(sha) {
            if (sha === head) return commit(head, [baseline], "chore(release): v1.2.3");
            if (sha === source) return commit(source, [baseline], "feat(export): add CSV export");
            return null;
          },
        }),
        async readEvidence() {
          return {
            ...evidence(),
            pullRequests: [
              {
                ...basePull,
                originalCommits: [{ ...original, subject: "chore(release): v1.2.3" }],
              },
            ],
          };
        },
      }),
    ),
    ["RELEASE_WRAPPER_IN_RANGE"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        async readEvidence() {
          return {
            ...evidence(),
            pullRequests: [
              { ...basePull, originalCommits: [{ ...original, author: "not valid" }] },
            ],
          };
        },
      }),
    ),
    ["ATTRIBUTION_INVALID"],
  );
  assert.deepEqual(
    await blockedCodes(
      ports({
        git: gitPort({
          async readCommit(sha) {
            if (sha === head) return commit(head, [baseline, head], "feat(export): add CSV export");
            if (sha === source) return commit(source, [baseline], "feat(export): add CSV export");
            return null;
          },
        }),
        async readEvidence() {
          return {
            ...evidence(),
            pullRequests: [
              {
                ...basePull,
                originalCommits: [{ ...original, parents: [baseline, head] }],
              },
            ],
          };
        },
      }),
    ),
    ["MISSING_ORIGINAL_EVIDENCE"],
  );
});

void test("Given breaking evidence and shuffled published records, When planned, Then the fixed structure and digest are stable", async () => {
  const pull = evidence().pullRequests[0];
  assert.ok(pull);
  const published = [
    { tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: false },
    { tag: "v2.0.0", targetOid: baseline, draft: true, prerelease: false },
  ];
  const breakingSubject = "feat(api)!: remove old API";
  const breakingGit = gitPort({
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
    async readCommit(sha) {
      if (sha === head) return commit(head, [baseline], breakingSubject);
      if (sha === source) return commit(source, [baseline], breakingSubject);
      return null;
    },
  });
  const first = await planRelease(
    ports({
      git: breakingGit,
      async readEvidence() {
        return {
          ...evidence(),
          publishedReleases: published,
          pullRequests: [
            {
              ...pull,
              originalCommits: [{ ...pull.originalCommits[0], subject: breakingSubject }],
            },
          ],
        };
      },
    }),
  );
  const second = await planRelease(
    ports({
      git: breakingGit,
      async readEvidence() {
        return {
          ...evidence(),
          publishedReleases: [...published].toReversed(),
          pullRequests: [
            {
              ...pull,
              originalCommits: [{ ...pull.originalCommits[0], subject: breakingSubject }],
            },
          ],
        };
      },
    }),
  );

  assert.equal(first.status, "planned");
  if (first.status !== "planned") return;
  assert.equal(first.digest, second.digest);
  assert.match(first.notes, /\*\*Breaking changes\*\*:/u);
  assert.match(first.notes, /feat\(api\)!: remove old API/u);
});

void test("Given an unreachable higher stable tag, When planned, Then the baseline is ambiguous", async () => {
  const result = await planRelease(
    ports({
      git: gitPort({
        async readSnapshot() {
          return {
            ok: true,
            reason: null,
            objectFormat: "sha256",
            branch: "main",
            headSha: source,
            tags: [
              {
                name: "v2.0.0",
                objectSha: "d".repeat(64),
                commitSha: "d".repeat(64),
                peeled: false,
              },
              { name: "v1.2.3", objectSha: baseline, commitSha: baseline, peeled: false },
            ],
          };
        },
        async isAncestor(left, right) {
          return left === baseline && right === source;
        },
      }),
    }),
  );

  assert.equal(result.status, "blocked");
  if (result.status === "blocked")
    assert.deepEqual(
      result.blockers.map((blocker) => blocker.code),
      ["BASELINE_AMBIGUOUS"],
    );
});

void test("Given conflicting records for one tag, When replayed, Then the conflict and digest are stable", async () => {
  const records = [
    { tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: false },
    { tag: "v1.2.3", targetOid: "d".repeat(64), draft: false, prerelease: false },
  ];
  const first = await planRelease(
    ports({
      async readEvidence() {
        return { ...evidence(), publishedReleases: records };
      },
      git: gitPort({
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
      }),
    }),
  );
  const second = await planRelease(
    ports({
      async readEvidence() {
        return { ...evidence(), publishedReleases: records.toReversed() };
      },
      git: gitPort({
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
      }),
    }),
  );

  assert.equal(first.status, "blocked");
  assert.equal(second.status, "blocked");
  if (first.status === "blocked" && second.status === "blocked") {
    assert.deepEqual(
      first.blockers.map((blocker) => blocker.code),
      ["BASELINE_EVIDENCE_CONFLICT"],
    );
    assert.equal(first.digest, second.digest);
  }
});

void test("Given attribution and literal escaping, When validated, Then valid values survive and markup is inert", () => {
  assert.equal(isValidAuthor("alice"), true);
  assert.equal(isValidAuthor("rolling-release[app]"), true);
  assert.equal(isValidAuthor("bad author"), false);
  assert.equal(
    escapeLiteral("feat(api)!: keep [x](y) <tag> & #1\u0007"),
    "feat(api)!: keep &#91;x&#93;(y) &#60;tag&#62; &#38; &#35;1&#7;",
  );
  assert.equal(
    canonicalJson({ b: undefined, a: { d: 1, c: [null, "x"] } }),
    '{"a":{"c":[null,"x"],"d":1}}',
  );
  assert.equal(canonicalJson(undefined), "null");
  const notes = renderReleaseNotes({
    repository,
    version: "1.0.0",
    date,
    changes: [
      {
        pullRequest: 41,
        commitSha: source,
        subject: "feat(api): add",
        author: "rolling-release[app]",
        section: "features",
        breaking: false,
        bump: 2,
      },
    ],
    requiredActions: [],
  });
  assert.match(notes, /https:\/\/source\.tanstack\.com\/apps\/rolling-release/u);
});

void test("[M3 review] Given an ordinary multi-commit squash, When planned, Then the complete original range is accepted", async () => {
  const basePull = evidence().pullRequests[0];
  assert.ok(basePull);
  const original = basePull.originalCommits[0];
  assert.ok(original);
  const first = "1".repeat(64);
  const result = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...evidence(),
          pullRequests: [
            {
              ...basePull,
              landingKind: "squash",
              commitCount: 2,
              originalCommits: [
                { ...original, sha: first, subject: "feat: first", parents: [baseline] },
                { ...original, sha: head, subject: "feat: second", parents: [first] },
              ],
            },
          ],
        };
      },
      git: gitPort({
        async readFirstParentRange() {
          return [source];
        },
        async readCommitRange(from) {
          return from === baseline ? [first, head] : [head];
        },
        async readCommit(sha) {
          if (sha === baseline) return commit(baseline, [], "chore: baseline");
          if (sha === source) return commit(source, [baseline], "custom squash");
          if (sha === first) return commit(first, [baseline], "feat: first");
          if (sha === head) return commit(head, [first], "feat: second");
          return null;
        },
      }),
    }),
  );
  assert.equal(result.status, "planned", JSON.stringify(result, null, 2));
  if (result.status === "planned") assert.equal(result.changes.length, 2);
});

void test("[M3 review] Given a provider landing parent contradicted by Git, When planned, Then it blocks", async () => {
  const basePull = evidence().pullRequests[0];
  assert.ok(basePull);
  const result = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...evidence(),
          pullRequests: [{ ...basePull, landingKind: "merge" }],
        };
      },
      git: gitPort({
        async readFirstParentRange() {
          return [source];
        },
        async readCommit(sha) {
          if (sha === baseline) return commit(baseline, [], "chore: baseline");
          if (sha === source) return commit(source, ["9".repeat(64), head], "merge landing");
          if (sha === head) return commit(head, [baseline], "feat(export): add CSV export");
          return null;
        },
      }),
    }),
  );
  assert.equal(result.status, "blocked", JSON.stringify(result, null, 2));
  assert.equal(result.blockers[0]?.code, "ASSOCIATION_CONFLICT");
});

void test("A missing original blocks with its exact identity while a different object remains a conflict", async () => {
  const original = gitPort();
  for (const replacement of [
    null,
    commit("d".repeat(64), [baseline], "feat(export): add CSV export"),
  ]) {
    const plan = await planRelease(
      ports({
        git: gitPort({
          async readCommit(sha) {
            return sha === head ? replacement : original.readCommit(sha);
          },
        }),
      }),
    );
    assert.equal(plan.status, "blocked");
    assert.equal(
      plan.blockers[0]?.code,
      replacement === null ? "MISSING_ORIGINAL_EVIDENCE" : "ASSOCIATION_CONFLICT",
    );
    if (replacement === null) assert.equal(plan.blockers[0]?.details?.commitSha, head);
  }
});
