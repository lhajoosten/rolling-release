import assert from "node:assert/strict";
import test from "node:test";

import {
  associateForgePullRequest,
  ForgeAssociationError,
} from "../src/domain/forge/association.ts";
import type { ForgeCommit, ForgePullRequest } from "../src/domain/forge/model.ts";
import type { ReleasePlanBlockerCode } from "../src/domain/release-plan/model.ts";

const repository = "acme/widget";
const base = "a".repeat(40);
const head = "b".repeat(40);
const landing = "c".repeat(40);
const tree = "d".repeat(40);
const stale = "e".repeat(40);
const other = "f".repeat(40);

function commit(
  sha: string,
  parents: readonly string[],
  subject = "feat(export): add CSV export",
  repositoryName = repository,
): ForgeCommit {
  return {
    repository: repositoryName,
    sha,
    tree,
    parents,
    subject,
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
  };
}

function pull(overrides: Partial<ForgePullRequest> = {}): ForgePullRequest {
  return {
    number: 41,
    state: "merged",
    draft: false,
    author: "alice",
    title: "custom squash title",
    body: "Required action: Restart the worker.",
    base: { repository, kind: "branch", name: "main", sha: base, tree: null },
    head: { repository, kind: "branch", name: "feature-export", sha: head, tree },
    mergeBase: { repository, kind: "branch", name: "main", sha: base, tree: null },
    landing: { sha: landing, tree, parents: [base] },
    originalCommits: [commit(head, [base])],
    ...overrides,
  };
}

function errorCode(code: ReleasePlanBlockerCode) {
  return (error: unknown) => {
    assert.ok(error instanceof ForgeAssociationError);
    assert.equal(error.code, code);
    return true;
  };
}

void test("[RR-015] Given a custom squash title and body action, When native evidence is associated, Then only the original commit subject is retained", () => {
  const result = associateForgePullRequest(pull(), repository);
  assert.equal(result.landingKind, "squash");
  assert.deepEqual(result.landings, [landing]);
  assert.equal(result.originalCommits[0]?.subject, "feat(export): add CSV export");
  assert.equal(result.requiredAction, null);
  assert.doesNotMatch(result.originalCommits[0]?.subject ?? "", /custom squash title/u);
});

void test("[RR-015] Given a stale recorded base with complete native proof, When associated, Then the proven base is used", () => {
  const result = associateForgePullRequest(
    pull({
      base: { repository, kind: "branch", name: "main", sha: stale, tree: null },
      originalCommits: [commit(head, [base])],
    }),
    repository,
  );
  assert.equal(result.base.sha, base);
  assert.equal(result.landingKind, "squash");
});

void test("[M3 review] Given multiple original commits, When associated, Then no stack is inferred from commit count", () => {
  const first = commit(other, [base], "feat(export): add first");
  const result = associateForgePullRequest(
    pull({ originalCommits: [first, commit(head, [other])] }),
    repository,
  );
  assert.equal(result.landingKind, "squash");
  assert.equal(result.originalCommits.length, 2);
});

void test("[RR-015] Given a merge native identity, When associated, Then both parents are corroborated", () => {
  const result = associateForgePullRequest(
    pull({ landing: { sha: landing, tree, parents: [base, head] } }),
    repository,
  );
  assert.equal(result.landingKind, "merge");
  assert.deepEqual(result.landings, [landing]);
});

void test("[RR-015] Given imported fork metadata, When associated, Then the head repository remains bound", () => {
  const forkCommit = commit(head, [base], "feat(export): add CSV export", "acme/fork");
  const result = associateForgePullRequest(
    pull({
      head: { repository: "acme/fork", kind: "branch", name: "feature-export", sha: head, tree },
      originalCommits: [forkCommit],
    }),
    repository,
  );
  assert.equal(result.head.repository, "acme/fork");
});

void test("[RR-015] Given SHA-256 native identities, When associated, Then full object identities are accepted", () => {
  const sha256Base = "1".repeat(64);
  const sha256Head = "2".repeat(64);
  const sha256Landing = "3".repeat(64);
  const sha256Tree = "4".repeat(64);
  const sha256Commit: ForgeCommit = {
    repository,
    sha: sha256Head,
    tree: sha256Tree,
    parents: [sha256Base],
    subject: "fix(export): retain settings",
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
  };
  const result = associateForgePullRequest(
    pull({
      base: { repository, kind: "branch", name: "main", sha: sha256Base, tree: null },
      head: {
        repository,
        kind: "branch",
        name: "feature-export",
        sha: sha256Head,
        tree: sha256Tree,
      },
      mergeBase: { repository, kind: "branch", name: "main", sha: sha256Base, tree: null },
      landing: { sha: sha256Landing, tree: sha256Tree, parents: [sha256Base] },
      originalCommits: [sha256Commit],
    }),
    repository,
  );
  assert.equal(result.head.sha, sha256Head);
  assert.equal(result.landings[0], sha256Landing);
});

void test("[RR-015] Given wrong repository, base, head, or duplicate evidence, When associated, Then it fails closed", () => {
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({
          base: { repository: "other/widget", kind: "branch", name: "main", sha: base, tree: null },
        }),
        repository,
      ),
    errorCode("REPOSITORY_MISMATCH"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ base: { repository, kind: "branch", name: "topic", sha: base, tree: null } }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () => associateForgePullRequest(pull({ originalCommits: [commit(other, [base])] }), repository),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ originalCommits: [commit(head, [base]), commit(head, [base])] }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ landing: { sha: landing, tree, parents: [base, other] } }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
});

void test("[RR-015] Given missing, malformed, or contradictory native evidence, When associated, Then every invalid shape blocks", () => {
  assert.throws(
    () => associateForgePullRequest(pull({ state: "open", landing: null }), repository),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () => associateForgePullRequest(pull({ author: null }), repository),
    errorCode("ATTRIBUTION_INVALID"),
  );
  assert.throws(
    () => associateForgePullRequest(pull({ originalCommits: [] }), repository),
    errorCode("MISSING_ORIGINAL_EVIDENCE"),
  );
  assert.throws(
    () => associateForgePullRequest(pull({ mergeBase: null }), repository),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ originalCommits: [{ ...commit(head, [base]), sha: "abc" }] }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ originalCommits: [commit(head, [base, base])] }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({
          originalCommits: [commit(head, [base], "feat(export): add CSV export", "other/widget")],
        }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.equal(
    associateForgePullRequest(
      pull({ body: "Required action: first\nRequired action: second" }),
      repository,
    ).requiredAction,
    null,
  );
  assert.doesNotThrow(() =>
    associateForgePullRequest(pull({ body: "Required action:   " }), repository),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({
          base: { repository, kind: "branch", name: "main", sha: stale, tree: null },
          mergeBase: { repository, kind: "branch", name: "main", sha: other, tree: null },
        }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ landing: { sha: landing, tree, parents: [other] } }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ landing: { sha: landing, tree, parents: [other, head] } }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ landing: { sha: head, tree, parents: [base] } }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
});

void test("[M3 review] Given contradictory native landing parents, When associated, Then the complete parent list is rejected", () => {
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({
          base: { repository, kind: "branch", name: "main", sha: other, tree: null },
          mergeBase: { repository, kind: "branch", name: "main", sha: other, tree: null },
          landing: { sha: landing, tree, parents: [other, head] },
        }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
});

void test("[M3 review] Given a landing parent inside the original footprint, When associated, Then it is rejected", () => {
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({
          base: { repository, kind: "branch", name: "main", sha: head, tree: null },
          mergeBase: { repository, kind: "branch", name: "main", sha: head, tree: null },
          landing: { sha: landing, tree, parents: [head] },
        }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
});

void test("[M3 review] Given a malformed recorded base, When associated, Then it is rejected", () => {
  assert.throws(
    () =>
      associateForgePullRequest(
        pull({ base: { repository, kind: "branch", name: "main", sha: "bad", tree: null } }),
        repository,
      ),
    errorCode("ASSOCIATION_CONFLICT"),
  );
});

void test("A synchronized PR may fork at a verified earlier main commit only", () => {
  const synced = pull({ originalCommits: [commit(other, [stale]), commit(head, [other, base])] });
  assert.throws(
    () => associateForgePullRequest(synced, repository, [base, stale]),
    errorCode("ASSOCIATION_CONFLICT"),
  );
  assert.equal(
    associateForgePullRequest(synced, repository, [stale, base, landing]).commitCount,
    2,
  );
});

void test("Source opening base is reconciled only with the complete first-parent segment", async () => {
  const { synchronizedSourcePull } = await import("../src/application/collect-release-evidence.ts");
  const range = [base, stale, other, landing];
  const original = pull({
    originalCommits: [commit(stale, [base]), commit(other, [stale]), commit(head, [other, base])],
    landing: { sha: landing, tree, parents: [other] },
  });
  const verified = synchronizedSourcePull(original, range);
  assert.equal(associateForgePullRequest(verified, repository, range).commitCount, 1);
  const incomplete = { ...original, originalCommits: original.originalCommits.slice(1) };
  assert.equal(synchronizedSourcePull(incomplete, range), incomplete);
});
