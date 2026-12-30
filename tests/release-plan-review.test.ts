import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { planRelease } from "../src/application/plan-release.ts";
import type {
  ReleaseGitCommit,
  ReleasePlanGitPort,
  ReleasePlanPorts,
} from "../src/ports/release-plan.ts";

const repository = "acme/widget";
const producer = "a".repeat(64);
const source = "c".repeat(64);
const baseline = "b".repeat(64);
const head = "e".repeat(64);
const firstOriginal = "1".repeat(64);
const tree = "f".repeat(64);
const date = "2026-12-30";

function gitCommit(
  sha: string,
  parents: readonly string[],
  subject = "chore: seed",
  overrides: Partial<ReleaseGitCommit> = {},
): ReleaseGitCommit {
  return {
    sha,
    tree,
    parents,
    subject,
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
    ...overrides,
  };
}

function original(
  sha: string,
  subject: string,
  parents: readonly string[] = [baseline],
  overrides: Record<string, unknown> = {},
) {
  return {
    sha,
    subject,
    author: "alice",
    gitAuthor: { name: "Alice Example", email: "alice@example.invalid" },
    parents,
    tree,
    corroboration: { kind: "local-git" },
    ...overrides,
  };
}

function capturedOriginal(
  subject: string,
  parents: readonly string[],
  capturedRepository = repository,
) {
  const raw = [
    `tree ${tree}`,
    ...parents.map((parent) => `parent ${parent}`),
    "author Alice Example <alice@example.invalid> 1798584517 +0000",
    "committer Alice Example <alice@example.invalid> 1798584517 +0000",
    "",
    subject,
  ].join("\n");
  const sha = createHash("sha256")
    .update(`commit ${String(Buffer.byteLength(raw))}\u0000`)
    .update(raw)
    .digest("hex");
  return {
    sha,
    commit: original(sha, subject, parents, {
      corroboration: {
        kind: "captured",
        capturedAt: "2026-12-30T12:00:00Z",
        repository: capturedRepository,
        commitObject: Buffer.from(raw).toString("hex"),
      },
    }),
  };
}

function evidence(pullRequests: readonly unknown[] = []) {
  return {
    schema: 1,
    repository,
    provider: "source",
    releaseBranch: "main",
    producer,
    source,
    date,
    publishedReleases: [],
    pullRequests,
  };
}

function squashPull(originalCommits: readonly unknown[], overrides: Record<string, unknown> = {}) {
  return {
    number: 41,
    state: "merged",
    commitCount: originalCommits.length,
    base: { repository, ref: "main", sha: baseline },
    head: { repository, ref: "feature", sha: head, tree },
    landingKind: "squash",
    landings: [source],
    originalCommits,
    requiredAction: null,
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
      return [source];
    },
    async readCommitRange() {
      return [firstOriginal, head];
    },
    async readCommit(sha) {
      if (sha === baseline) return gitCommit(baseline, [], "chore: baseline");
      if (sha === source) return gitCommit(source, [baseline], "feat(export): add CSV export");
      if (sha === firstOriginal)
        return gitCommit(firstOriginal, [baseline], "feat(export): add first");
      if (sha === head) return gitCommit(head, [firstOriginal], "feat(export): add CSV export");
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

const taggedGit = (overrides: Partial<ReleasePlanGitPort> = {}) =>
  gitPort({
    async readSnapshot() {
      return {
        ok: true,
        reason: null,
        objectFormat: "sha256",
        branch: "main",
        headSha: source,
        tags: [{ name: "v1.10.0", objectSha: baseline, commitSha: baseline, peeled: false }],
      };
    },
    ...overrides,
  });

function ports(overrides: Partial<ReleasePlanPorts> = {}): ReleasePlanPorts {
  return {
    repository,
    provider: "source",
    git: gitPort(),
    async readEvidence() {
      return evidence([
        squashPull([
          original(firstOriginal, "feat(export): add first"),
          original(head, "feat(export): add CSV export", [firstOriginal]),
        ]),
      ]);
    },
    ...overrides,
  };
}

void test("[RR-005] Given an incomplete original footprint, When planned, Then it blocks instead of omitting verified work", async () => {
  const result = await planRelease(
    ports({
      async readEvidence() {
        return evidence([squashPull([original(head, "feat(export): add CSV export", [baseline])])]);
      },
      git: gitPort({
        async readCommitRange() {
          return [firstOriginal, head];
        },
        async readCommit(sha) {
          if (sha === firstOriginal)
            return gitCommit(firstOriginal, [baseline], "feat(export): add first");
          if (sha === head) return gitCommit(head, [firstOriginal], "feat(export): add CSV export");
          if (sha === source) return gitCommit(source, [baseline], "feat(export): add CSV export");
          return null;
        },
      }),
    }),
  );

  assert.equal(result.status, "blocked");
});

void test("[RR-005] Given contradictory original objects, When planned, Then Git corroboration blocks", async () => {
  const corroboratingGit = gitPort({
    async readCommit(sha) {
      if (sha === firstOriginal)
        return gitCommit(firstOriginal, [baseline], "feat(export): add first");
      if (sha === head) return gitCommit(head, [firstOriginal], "feat(export): add CSV export");
      if (sha === source) return gitCommit(source, [baseline], "feat(export): add CSV export");
      return null;
    },
  });

  const originals = [
    original(firstOriginal, "feat(export): add first"),
    original(firstOriginal, "feat(export): add first"),
    original(head, "feat(export): add CSV export", [firstOriginal]),
  ];

  const falseTree = await planRelease(
    ports({
      git: corroboratingGit,
      async readEvidence() {
        return evidence([squashPull([originals[0]!, { ...originals[1]!, tree: "d".repeat(64) }])]);
      },
    }),
  );
  assert.equal(falseTree.status, "blocked");

  const falseSubject = await planRelease(
    ports({
      git: corroboratingGit,
      async readEvidence() {
        return evidence([
          squashPull([
            originals[0]!,
            original(head, "fix(export): pretend it was a fix", [firstOriginal]),
          ]),
        ]);
      },
    }),
  );
  assert.equal(falseSubject.status, "blocked");

  const fabricatedParent = await planRelease(
    ports({
      git: corroboratingGit,
      async readEvidence() {
        return evidence([
          squashPull([
            original(firstOriginal, "feat(export): add first", [baseline, "d".repeat(64)]),
            original(head, "feat(export): add CSV export", [firstOriginal]),
          ]),
        ]);
      },
    }),
  );
  assert.equal(fabricatedParent.status, "blocked");
});

void test("[RR-005] Given a captured original object, When its fields are false, Then hashing blocks", async () => {
  const raw = [
    `tree ${tree}`,
    `parent ${baseline}`,
    "author Alice Example <alice@example.invalid> 1798584517 +0000",
    "committer Alice Example <alice@example.invalid> 1798584517 +0000",
    "",
    "feat(export): add CSV export",
  ].join("\n");
  const sha = createHash("sha256")
    .update(`commit ${String(Buffer.byteLength(raw))}\u0000`)
    .update(raw)
    .digest("hex");
  const result = await planRelease(
    ports({
      async readEvidence() {
        return evidence([
          squashPull([
            original(sha, "fix(export): pretend it was a fix", [baseline], {
              corroboration: {
                kind: "captured",
                capturedAt: "2026-12-30T12:00:00Z",
                repository,
                commitObject: Buffer.from(raw).toString("hex"),
              },
            }),
          ]),
        ]);
      },
      git: gitPort({
        async readCommit(commitSha) {
          return commitSha === source
            ? gitCommit(source, [baseline], "feat(export): add CSV export")
            : null;
        },
        async readCommitRange() {
          return [source];
        },
      }),
    }),
  );

  assert.equal(result.status, "blocked");
});

void test("[RR-005] Given a valid captured original object, When planned, Then it is accepted without a local object", async () => {
  const raw = [
    `tree ${tree}`,
    `parent ${baseline}`,
    "author Alice Example <alice@example.invalid> 1798584517 +0000",
    "committer Alice Example <alice@example.invalid> 1798584517 +0000",
    "",
    "feat(export): add CSV export",
  ].join("\n");
  const sha = createHash("sha256")
    .update(`commit ${String(Buffer.byteLength(raw))}\u0000`)
    .update(raw)
    .digest("hex");
  const result = await planRelease(
    ports({
      git: gitPort({
        async readCommit(commitSha) {
          if (commitSha === baseline) return gitCommit(baseline, [], "chore: baseline");
          return commitSha === source
            ? gitCommit(source, [baseline], "feat(export): add CSV export")
            : null;
        },
      }),
      async readEvidence() {
        return evidence([
          squashPull(
            [
              original(sha, "feat(export): add CSV export", [baseline], {
                gitAuthor: { name: "Alice Example", email: "alice@example.invalid" },
                corroboration: {
                  kind: "captured",
                  capturedAt: "2026-12-30T12:00:00Z",
                  repository,
                  commitObject: Buffer.from(raw).toString("hex"),
                },
              }),
            ],
            { head: { repository, ref: "feature", sha, tree } },
          ),
        ]);
      },
    }),
  );

  assert.equal(result.status, "planned", JSON.stringify(result, null, 2));
});

void test("[RR-005] Given a forked captured PR with an omitted ancestor, When planned, Then the incomplete history blocks", async () => {
  const fork = "other/fork";
  const missing = "d".repeat(64);
  const fix = capturedOriginal("fix(export): retain settings", [missing], fork);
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
            tags: [{ name: "v1.10.0", objectSha: baseline, commitSha: baseline, peeled: false }],
          };
        },
      }),
      async readEvidence() {
        return {
          ...evidence([
            squashPull([fix.commit], {
              head: { repository: fork, ref: "feature", sha: fix.sha, tree },
            }),
          ]),
          publishedReleases: [
            { tag: "v1.10.0", targetOid: baseline, draft: false, prerelease: false },
          ],
        };
      },
    }),
  );

  assert.equal(result.status, "blocked", JSON.stringify(result, null, 2));
});

void test("[RR-005] Given a complete forked captured history, When planned, Then the verified base relationship is accepted", async () => {
  const fork = "other/fork";
  const breaking = capturedOriginal("feat(api)!: remove old API", [baseline], fork);
  const fix = capturedOriginal("fix(export): retain settings", [breaking.sha], fork);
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
            tags: [{ name: "v1.10.0", objectSha: baseline, commitSha: baseline, peeled: false }],
          };
        },
      }),
      async readEvidence() {
        return {
          ...evidence([
            squashPull([breaking.commit, fix.commit], {
              head: { repository: fork, ref: "feature", sha: fix.sha, tree },
            }),
          ]),
          publishedReleases: [
            { tag: "v1.10.0", targetOid: baseline, draft: false, prerelease: false },
          ],
        };
      },
    }),
  );

  assert.equal(result.status, "planned", JSON.stringify(result, null, 2));
  if (result.status === "planned") assert.equal(result.version, "2.0.0");
});

void test("[RR-005] Given a base outside landing ancestry, When planned, Then every evidence mode blocks", async () => {
  const wrongBase = "d".repeat(64);
  const fixSha = "9".repeat(64);
  const fork = "other/fork";
  const subject = "fix(export): retain settings";
  const localFix = original(fixSha, subject, [wrongBase]);
  const capturedFix = capturedOriginal(subject, [wrongBase]);
  const forkedFix = capturedOriginal(subject, [wrongBase], fork);
  const cases: readonly {
    readonly label: string;
    readonly git: ReleasePlanGitPort;
    readonly pull: unknown;
  }[] = [
    {
      label: "local",
      git: taggedGit({
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [], "chore: baseline");
          if (sha === source) return gitCommit(source, [baseline], subject);
          if (sha === fixSha) return gitCommit(fixSha, [wrongBase], subject);
          return null;
        },
        async readCommitRange() {
          return [fixSha];
        },
      }),
      pull: squashPull([localFix], {
        base: { repository, ref: "main", sha: wrongBase },
        head: { repository, ref: "feature", sha: fixSha, tree },
      }),
    },
    {
      label: "captured",
      git: taggedGit(),
      pull: squashPull([capturedFix.commit], {
        base: { repository, ref: "main", sha: wrongBase },
        head: { repository, ref: "feature", sha: capturedFix.sha, tree },
      }),
    },
    {
      label: "forked",
      git: taggedGit(),
      pull: squashPull([forkedFix.commit], {
        base: { repository, ref: "main", sha: wrongBase },
        head: { repository: fork, ref: "feature", sha: forkedFix.sha, tree },
      }),
    },
    {
      label: "rebase",
      git: taggedGit(),
      pull: squashPull([forkedFix.commit], {
        base: { repository, ref: "main", sha: wrongBase },
        head: { repository: fork, ref: "feature", sha: forkedFix.sha, tree },
        landingKind: "rebase",
      }),
    },
  ];

  for (const testCase of cases) {
    const result = await planRelease(
      ports({
        git: testCase.git,
        async readEvidence() {
          return {
            ...evidence([testCase.pull]),
            publishedReleases: [
              { tag: "v1.10.0", targetOid: baseline, draft: false, prerelease: false },
            ],
          };
        },
      }),
    );
    assert.equal(result.status, "blocked", `${testCase.label}: ${JSON.stringify(result, null, 2)}`);
  }
});

void test("[RR-005] Given an older claimed base covering released history, When planned, Then every evidence mode blocks", async () => {
  const oldBase = "d".repeat(64);
  const intermediateLanding = "7".repeat(64);
  const releasedSubject = "feat(api)!: remove old API";
  const fixSubject = "fix(export): retain settings";
  const fork = "other/fork";
  const forkedFix = capturedOriginal(fixSubject, [baseline], fork);
  // The released breaking commit carries the baseline tag and the claimed base is an
  // older ancestor, so the claimed footprint would re-include already-released work.
  const releasedAncestry = (left: string, right: string) =>
    left === right || left === baseline || (left === oldBase && right === baseline);
  const cases: readonly {
    readonly label: string;
    readonly git: ReleasePlanGitPort;
    readonly pull: unknown;
  }[] = [
    {
      label: "local",
      git: taggedGit({
        async isAncestor(left, right) {
          return releasedAncestry(left, right);
        },
        async readCommitRange() {
          return [baseline, head];
        },
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [oldBase], releasedSubject);
          if (sha === head) return gitCommit(head, [baseline], fixSubject);
          if (sha === source) return gitCommit(source, [baseline], fixSubject);
          return null;
        },
      }),
      pull: squashPull(
        [original(baseline, releasedSubject, [oldBase]), original(head, fixSubject, [baseline])],
        { base: { repository, ref: "main", sha: oldBase } },
      ),
    },
    {
      label: "captured",
      git: taggedGit({
        async isAncestor(left, right) {
          return releasedAncestry(left, right);
        },
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [oldBase], releasedSubject);
          if (sha === source) return gitCommit(source, [baseline], fixSubject);
          return null;
        },
      }),
      pull: squashPull(
        [
          original(baseline, releasedSubject, [oldBase]),
          capturedOriginal(fixSubject, [baseline]).commit,
        ],
        { base: { repository, ref: "main", sha: oldBase } },
      ),
    },
    {
      label: "forked",
      git: taggedGit({
        async isAncestor(left, right) {
          return releasedAncestry(left, right);
        },
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [oldBase], releasedSubject);
          if (sha === source) return gitCommit(source, [baseline], fixSubject);
          return null;
        },
      }),
      pull: squashPull([original(baseline, releasedSubject, [oldBase]), forkedFix.commit], {
        base: { repository, ref: "main", sha: oldBase },
        head: { repository: fork, ref: "feature", sha: forkedFix.sha, tree },
      }),
    },
    {
      label: "rebase",
      git: taggedGit({
        async isAncestor(left, right) {
          return releasedAncestry(left, right);
        },
        async readFirstParentRange() {
          return [intermediateLanding, source];
        },
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [oldBase], releasedSubject);
          if (sha === intermediateLanding)
            return gitCommit(intermediateLanding, [baseline], releasedSubject);
          if (sha === source) return gitCommit(source, [intermediateLanding], fixSubject);
          if (sha === head) return gitCommit(head, [baseline], fixSubject);
          return null;
        },
      }),
      pull: squashPull(
        [original(baseline, releasedSubject, [oldBase]), original(head, fixSubject, [baseline])],
        {
          base: { repository, ref: "main", sha: oldBase },
          landingKind: "rebase",
          landings: [intermediateLanding, source],
        },
      ),
    },
  ];

  for (const testCase of cases) {
    const result = await planRelease(
      ports({
        git: testCase.git,
        async readEvidence() {
          return {
            ...evidence([testCase.pull]),
            publishedReleases: [
              { tag: "v1.10.0", targetOid: baseline, draft: false, prerelease: false },
            ],
          };
        },
      }),
    );
    assert.equal(result.status, "blocked", `${testCase.label}: ${JSON.stringify(result, null, 2)}`);
  }
});

void test("[RR-005] Given the correct claimed base after released history, When planned, Then the patch release is planned", async () => {
  const result = await planRelease(
    ports({
      git: taggedGit({
        async readCommitRange() {
          return [head];
        },
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [], "chore: baseline");
          if (sha === head) return gitCommit(head, [baseline], "fix(export): retain settings");
          if (sha === source) return gitCommit(source, [baseline], "fix(export): retain settings");
          return null;
        },
      }),
      async readEvidence() {
        return {
          ...evidence([squashPull([original(head, "fix(export): retain settings", [baseline])])]),
          publishedReleases: [
            { tag: "v1.10.0", targetOid: baseline, draft: false, prerelease: false },
          ],
        };
      },
    }),
  );

  assert.equal(result.status, "planned", JSON.stringify(result, null, 2));
  if (result.status === "planned") assert.equal(result.version, "1.10.1");
});

void test("[RR-005] Given inconsistent rebase mappings, When planned, Then cardinality and intermediate trees block", async () => {
  const secondOriginal = "2".repeat(64);
  const secondTree = "3".repeat(64);
  const baseGit = gitPort({
    async readFirstParentRange() {
      return [firstOriginal, source];
    },
    async readCommitRange() {
      return [secondOriginal, head];
    },
    async readCommit(sha) {
      if (sha === firstOriginal) return gitCommit(firstOriginal, [baseline], "feat: first");
      if (sha === source)
        return gitCommit(source, [firstOriginal], "feat: second", { tree: secondTree });
      if (sha === secondOriginal) return gitCommit(secondOriginal, [baseline], "feat: first");
      if (sha === head)
        return gitCommit(head, [secondOriginal], "feat: second", { tree: secondTree });
      return null;
    },
  });
  const mapped = squashPull(
    [
      original(secondOriginal, "feat: first"),
      original(head, "feat: second", [secondOriginal], { tree: secondTree }),
    ],
    { landingKind: "rebase", landings: [firstOriginal, source] },
  );

  const missingOriginal = await planRelease(
    ports({
      git: baseGit,
      async readEvidence() {
        return evidence([
          squashPull([original(head, "feat: second", [baseline], { tree: secondTree })], {
            landingKind: "rebase",
            landings: [firstOriginal, source],
          }),
        ]);
      },
    }),
  );
  assert.equal(missingOriginal.status, "blocked");

  const mislabelledSquash = await planRelease(
    ports({
      git: baseGit,
      async readEvidence() {
        return evidence([mapped]);
      },
    }),
  );
  assert.equal(mislabelledSquash.status, "blocked");

  const unrelatedTree = await planRelease(
    ports({
      git: gitPort({
        async readFirstParentRange() {
          return [firstOriginal, source];
        },
        async readCommit(sha) {
          if (sha === firstOriginal)
            return gitCommit(firstOriginal, [baseline], "feat: first", { tree: "d".repeat(64) });
          if (sha === source)
            return gitCommit(source, [firstOriginal], "feat: second", { tree: secondTree });
          if (sha === secondOriginal) return gitCommit(secondOriginal, [baseline], "feat: first");
          if (sha === head)
            return gitCommit(head, [secondOriginal], "feat: second", { tree: secondTree });
          return null;
        },
      }),
      async readEvidence() {
        return evidence([mapped]);
      },
    }),
  );
  assert.equal(unrelatedTree.status, "blocked");
});

void test("[RR-004] Given published releases without local tags, When planning, Then bootstrap cannot restart history", async () => {
  const result = await planRelease(
    ports({
      async readEvidence() {
        return {
          ...evidence([
            squashPull([
              original(firstOriginal, "feat(export): add first"),
              original(head, "feat(export): add CSV export", [firstOriginal]),
            ]),
          ]),
          publishedReleases: [
            { tag: "v1.10.0", targetOid: baseline, draft: false, prerelease: false },
          ],
        };
      },
    }),
  );

  assert.equal(result.status, "blocked");
});

void test("[RR-004] Given inverted reachable tag history, When planned, Then ordering blocks", async () => {
  const lower = "1".repeat(64);
  const higher = "2".repeat(64);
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
              { name: "v1.2.3", objectSha: lower, commitSha: lower, peeled: false },
              { name: "v1.10.0", objectSha: higher, commitSha: higher, peeled: false },
            ],
          };
        },
        async isAncestor(left, right) {
          if (left === higher && right === source) return true;
          if (left === lower && right === source) return true;
          return left === baseline && right === source;
        },
        async readFirstParentRange() {
          return [higher, source];
        },
        async readCommit(sha) {
          if (sha === higher) return gitCommit(higher, [baseline], "chore: higher");
          if (sha === source) return gitCommit(source, [higher], "feat: later");
          return null;
        },
      }),
    }),
  );

  assert.equal(result.status, "blocked");
});

void test("[RR-004] Given older unreachable historical tags, When planned, Then the highest reachable tag remains the baseline", async () => {
  const older = "3".repeat(64);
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
              { name: "v1.10.0", objectSha: source, commitSha: source, peeled: false },
              { name: "v0.9.0", objectSha: older, commitSha: older, peeled: false },
            ],
          };
        },
        async isAncestor(left, right) {
          return left === source && right === source;
        },
        async readFirstParentRange() {
          return [];
        },
      }),
      async readEvidence() {
        return evidence([]);
      },
    }),
  );

  assert.equal(result.status, "no-release", JSON.stringify(result, null, 2));
  if (result.status === "no-release") assert.equal(result.baseline?.reference, "v1.10.0");
});

void test("[RR-006] Given source-revision configuration, When planned, Then uncommitted workspace settings cannot authorize a major", async () => {
  const result = await planRelease(
    ports({
      git: gitPort({
        async readTrackedFile(revision, path) {
          assert.equal(revision, source);
          return path === ".rolling-release/config.json"
            ? JSON.stringify({ startSha: baseline })
            : null;
        },
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [], "chore: baseline");
          if (sha === source) return gitCommit(source, [baseline], "docs: explain exports");
          if (sha === firstOriginal)
            return gitCommit(firstOriginal, [baseline], "docs: explain exports");
          if (sha === head) return gitCommit(head, [firstOriginal], "docs: explain CSV export");
          return null;
        },
      }),
      async readEvidence() {
        return evidence([
          squashPull([
            original(firstOriginal, "docs: explain exports"),
            original(head, "docs: explain CSV export", [firstOriginal]),
          ]),
        ]);
      },
    }),
  );

  assert.equal(result.status, "pending", JSON.stringify(result, null, 2));
});

void test("[RR-008] Given canonical evidence order, When replayed, Then published records do not change the digest", async () => {
  const records = [
    { tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: false },
    { tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: false },
    { tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: true },
  ];
  const canonicalGit = gitPort({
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
  });
  const first = await planRelease(
    ports({
      git: canonicalGit,
      async readEvidence() {
        return {
          ...evidence([
            squashPull([
              original(firstOriginal, "feat(export): add first"),
              original(head, "feat(export): add CSV export", [firstOriginal]),
            ]),
          ]),
          publishedReleases: records,
        };
      },
    }),
  );
  const second = await planRelease(
    ports({
      git: canonicalGit,
      async readEvidence() {
        return {
          ...evidence([
            squashPull([
              original(firstOriginal, "feat(export): add first"),
              original(head, "feat(export): add CSV export", [firstOriginal]),
            ]),
          ]),
          publishedReleases: [...records].toReversed(),
        };
      },
    }),
  );

  assert.equal(first.status, "planned", JSON.stringify(first, null, 2));
  assert.equal(second.status, "planned", JSON.stringify(second, null, 2));
  if (first.status === "planned" && second.status === "planned")
    assert.equal(first.digest, second.digest);
});

void test("[RR-007] Given fixed presentation, When rendered, Then date separator and descriptive summary are exact", async () => {
  const result = await planRelease(
    ports({
      git: gitPort({
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [], "chore: baseline");
          if (sha === source) return gitCommit(source, [baseline], "feat(export): add CSV export");
          if (sha === firstOriginal)
            return gitCommit(firstOriginal, [baseline], "feat(export): add CSV export");
          if (sha === head) return gitCommit(head, [firstOriginal], "fix(export): retain settings");
          return null;
        },
      }),
      async readEvidence() {
        return evidence([
          squashPull([
            original(firstOriginal, "feat(export): add CSV export"),
            original(head, "fix(export): retain settings", [firstOriginal]),
          ]),
        ]);
      },
    }),
  );

  assert.equal(result.status, "planned");
  if (result.status !== "planned") return;
  assert.match(result.notes, /^\[v0\.1\.0\] - \[2026-12-30\]\n\n---\n\n## Summary\n/u);
  assert.match(
    result.notes,
    /Approved changes: feat\(export\): add CSV export; fix\(export\): retain settings\./u,
  );
  assert.match(result.notes, /feat\(export\): add CSV export/u);
  assert.match(result.notes, /fix\(export\): retain settings/u);
  assert.doesNotMatch(result.notes, /This release contains/u);
});

void test("[RR-006] Given unknown classification, When blocked, Then diagnostics identify the commit and normalization", async () => {
  const result = await planRelease(
    ports({
      git: gitPort({
        async readCommitRange() {
          return [head];
        },
        async readCommit(sha) {
          if (sha === baseline) return gitCommit(baseline, [], "chore: baseline");
          if (sha === source) return gitCommit(source, [baseline], "improve(export): make better");
          if (sha === head) return gitCommit(head, [baseline], "improve(export): make better");
          return null;
        },
      }),
      async readEvidence() {
        return evidence([squashPull([original(head, "improve(export): make better", [baseline])])]);
      },
    }),
  );

  assert.equal(result.status, "blocked");
  if (result.status !== "blocked") return;
  const blocker = result.blockers.find((item) => item.code === "CLASSIFICATION_UNKNOWN");
  assert.ok(blocker);
  assert.equal(blocker.details?.commitSha, head);
  assert.equal(blocker.details?.subject, "improve(export): make better");
  assert.equal(blocker.details?.normalizationRequired, true);
});

void test("[RR-008] Given producer identity, When planned, Then it is bound into the result and digest", async () => {
  const first = await planRelease(ports());
  const second = await planRelease(
    ports({
      async readEvidence() {
        const value = evidence([
          squashPull([
            original(firstOriginal, "feat(export): add first"),
            original(head, "feat(export): add CSV export", [firstOriginal]),
          ]),
        ]);
        return { ...value, producer: "d".repeat(64) };
      },
    }),
  );

  assert.equal(first.status, "planned");
  assert.equal(second.status, "planned");
  if (first.status !== "planned" || second.status !== "planned") return;
  assert.equal(first.producer, producer);
  assert.equal(second.producer, "d".repeat(64));
  assert.notEqual(first.digest, second.digest);
});

void test("[RR-005] Given captured work on an older base, When prior history overlaps or cannot be read, Then planning blocks", async () => {
  const older = "d".repeat(64);
  const captured = capturedOriginal("feat(api)!: remove method", [older]);
  const pull = squashPull([captured.commit], {
    base: { repository, ref: "main", sha: older },
    head: { repository, ref: "feature", sha: captured.sha, tree },
  });
  for (const prior of [[captured.sha, baseline], null, [], [baseline]]) {
    const result = await planRelease(
      ports({
        git: taggedGit({
          async isAncestor(left, right) {
            return left === baseline || (left === older && right === baseline);
          },
          async readCommitRange(from, to) {
            assert.equal(from, older);
            assert.equal(to, baseline);
            return prior;
          },
        }),
        async readEvidence() {
          return evidence([pull]);
        },
      }),
    );
    if (prior === null || prior.length === 0)
      assert.equal(result.blockers[0]?.code, "GIT_UNAVAILABLE");
    else if (prior.includes(captured.sha))
      assert.equal(result.blockers[0]?.code, "ASSOCIATION_CONFLICT");
    else assert.equal(result.status, "planned");
  }
});

void test("[RR-014] Given historical PRs, When live and captured planning replay, Then applicable evidence and digests agree", async () => {
  const relevant = squashPull([
    original(firstOriginal, "feat(export): add first"),
    original(head, "feat(export): add CSV export", [firstOriginal]),
  ]);
  const historical = squashPull([original("9".repeat(64), "feat: old")], {
    number: 42,
    landings: ["8".repeat(64)],
  });
  const readEvidence = async () => evidence([relevant, historical]);
  const live = await planRelease(ports({ liveEvidence: true, readEvidence }));
  const captured = await planRelease(ports({ readEvidence }));
  assert.equal(live.status, "planned", JSON.stringify(live, null, 2));
  assert.equal(captured.status, "planned", JSON.stringify(captured, null, 2));
  assert.equal(live.digest, captured.digest);
});

void test("[M3 review] Given an out-of-range PR with another object format, When replayed, Then it is excluded before format validation", async () => {
  const relevant = squashPull([
    original(firstOriginal, "feat(export): add first"),
    original(head, "feat(export): add CSV export", [firstOriginal]),
  ]);
  const historical = squashPull(
    [original("9".repeat(40), "feat: old", [baseline], { tree: "f".repeat(40) })],
    { number: 42, landings: ["8".repeat(40)] },
  );
  const readEvidence = async () => evidence([relevant, historical]);
  const live = await planRelease(ports({ liveEvidence: true, readEvidence }));
  const captured = await planRelease(ports({ readEvidence }));
  assert.equal(live.status, "planned", JSON.stringify(live, null, 2));
  assert.equal(captured.status, "planned", JSON.stringify(captured, null, 2));
  assert.equal(live.digest, captured.digest);
});
