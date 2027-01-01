import assert from "node:assert/strict";
import test from "node:test";

import { createSourceForgePort } from "../src/adapters/source/forge.ts";
import type { SourceForgeOptions } from "../src/adapters/source/forge.ts";

const repository = "acme/widget";
const sha = "a".repeat(40);
const tree = "b".repeat(40);
const landing = "c".repeat(40);
const head = "d".repeat(40);
const base = "e".repeat(40);
const baseUrl = "https://source.example.test/api/v1/";

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const metadata = {
  id: "repo-id",
  owner: "acme",
  name: "widget",
  visibility: "public",
  objectFormat: "sha1",
  defaultBranch: "main",
  archived: false,
  viewerCanAdminister: true,
  branches: ["main"],
};

const pull = {
  number: 41,
  state: "merged",
  draft: false,
  author: "alice",
  title: "custom squash title",
  body: "Required action: Restart the worker.",
  base: "main",
  baseSha: base,
  head: "feature-export",
  headRepo: repository,
  headSha: head,
  mergeCommitSha: landing,
  mergedAt: 1,
  mergedBy: "alice",
};

const commit = (shaValue: string, parents: readonly string[], subject: string) => ({
  sha: shaValue,
  title: subject,
  message: `${subject}\n`,
  author: { name: "Alice", email: "alice@example.invalid" },
  parents,
  tree,
});

function commitList(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    baseSha: base,
    headSha: head,
    mergeBaseSha: base,
    available: true,
    unavailable: null,
    tooLarge: null,
    commitsTruncated: false,
    commits: [commit(head, [base], "feat(export): add CSV export")],
    next: null,
    ...overrides,
  };
}

function contractAdapter(
  handler: (url: string) => Response | Promise<Response>,
  options: Partial<SourceForgeOptions> = {},
) {
  return createSourceForgePort({
    repository,
    baseUrl,
    fetch: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return handler(url);
    },
    ...options,
  });
}

void test("[RR-014] Given native Source records, When the public forge contract reads, Then identities and exact trees are normalized", async () => {
  const requests: string[] = [];
  const adapter = createSourceForgePort({
    repository,
    baseUrl,
    fetch: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requests.push(url);
      if (url === `${baseUrl}repos/${repository}`) return json(metadata);
      if (url === `${baseUrl}repos/${repository}/pulls?state=closed`)
        return json({
          items: [
            { number: 41, state: "merged", base: "main", head: "feature-export", headSha: head },
          ],
          next: null,
        });
      if (url === `${baseUrl}repos/${repository}/pulls/41`) return json(pull);
      if (url === `${baseUrl}repos/${repository}/pulls/41/commits`)
        return json({
          baseSha: base,
          headSha: head,
          mergeBaseSha: base,
          available: true,
          unavailable: null,
          tooLarge: null,
          commitsTruncated: false,
          commits: [commit(head, [base], "feat(export): add CSV export")],
        });
      if (url === `${baseUrl}repos/${repository}/commits/${landing}`)
        return json(commit(landing, [base], "custom squash title"));
      if (url === `${baseUrl}repos/${repository}/commits/${head}`)
        return json(commit(head, [base], "feat(export): add CSV export"));
      if (url === `${baseUrl}repos/${repository}/releases?limit=100`)
        return json({
          releases: [
            {
              id: "release-id",
              tag: "v1.0.0",
              name: "v1.0.0",
              body: "notes",
              targetOid: sha,
              draft: false,
              prerelease: false,
            },
          ],
          next: null,
        });
      return json({ error: "unexpected" }, 500);
    },
  });

  assert.deepEqual(await adapter.readRepository(), { ok: true, value: metadata });
  const page = await adapter.readPullRequestPage({ repository, state: "closed" });
  if (!page.ok) assert.fail(page.reason);
  assert.equal(page.ok, true);
  assert.equal(page.value.items[0]?.number, 41);
  assert.equal(page.value.items[0]?.head.sha, head);

  const detail = await adapter.readPullRequest(repository, 41);
  if (!detail.ok) assert.fail(detail.reason);
  assert.equal(detail.ok, true);
  assert.equal(detail.value.head.tree, tree);
  assert.equal(detail.value.landing?.tree, tree);
  assert.deepEqual(detail.value.landing?.parents, [base]);
  assert.equal(detail.value.mergeBase?.sha, base);

  const commits = await adapter.readPullRequestCommits(repository, 41, head);
  if (!commits.ok) assert.fail(commits.reason);
  assert.equal(commits.ok, true);
  assert.equal(commits.value.length, 1);
  assert.equal(commits.value[0]?.sha, head);
  assert.equal(commits.value[0]?.tree, tree);
  assert.equal(commits.value[0]?.subject, "feat(export): add CSV export");

  const commitResult = await adapter.readCommit(repository, head);
  if (!commitResult.ok) assert.fail(commitResult.reason);
  assert.equal(commitResult.ok, true);
  assert.equal(commitResult.value.sha, head);
  assert.equal(commitResult.value.tree, tree);

  const releases = await adapter.readReleasePage({ repository });
  if (!releases.ok) assert.fail(releases.reason);
  assert.equal(releases.ok, true);
  assert.equal(releases.value.items[0]?.id, "release-id");
  assert.equal(releases.value.items[0]?.targetOid, sha);
  assert.equal(releases.value.next, null);

  assert.ok(requests.every((url) => url.startsWith(baseUrl)));
});

void test("[RR-017] Given a read-only Source adapter, When write operations are requested, Then every unsupported operation fails closed without a request", async () => {
  let calls = 0;
  const adapter = createSourceForgePort({
    repository,
    baseUrl,
    fetch: async () => {
      calls++;
      return json(metadata);
    },
  });

  assert.deepEqual(adapter.capabilities, {
    readRepository: true,
    readPullRequests: true,
    readCommits: true,
    readReleases: true,
    createDraft: false,
    publishRelease: false,
    editPullRequest: false,
    closePullRequest: false,
    namespaceOperations: false,
  });

  for (const operation of [
    "create-draft",
    "publish-release",
    "edit-pull-request",
    "close-pull-request",
    "namespace-operation",
  ] as const) {
    assert.deepEqual(
      adapter.checkWrite({
        operation,
        repository,
        releaseBranch: "main",
        proposalBranch: "release/next",
        tag: "v1.0.0",
        targetOid: sha,
        draft: true,
      }),
      { allowed: false, reason: "unsupported" },
    );
  }
  assert.equal(calls, 0);
});

void test("[RR-016] Given malformed, truncated, or wrong-head commit evidence, When read, Then it is rejected", async () => {
  const malformed = contractAdapter(() => json({ sha: head }));
  assert.deepEqual(await malformed.readCommit(repository, head), { ok: false, reason: "invalid" });

  const truncated = contractAdapter(() => json(commitList({ commitsTruncated: true })));
  assert.deepEqual(await truncated.readPullRequestCommits(repository, 41, head), {
    ok: false,
    reason: "invalid",
  });

  const wrongHead = contractAdapter(() => json(commitList({ headSha: "f".repeat(40) })));
  assert.deepEqual(await wrongHead.readPullRequestCommits(repository, 41, head), {
    ok: false,
    reason: "invalid",
  });

  const repeated = contractAdapter((url) => {
    if (url.endsWith("?cursor=next-1")) return json(commitList({ next: "next-1" }));
    return json(commitList({ next: "next-1" }));
  });
  assert.deepEqual(await repeated.readPullRequestCommits(repository, 41, head), {
    ok: false,
    reason: "invalid",
  });
});

void test("[RR-014] Given a commit list without trees, When details are resolved, Then exact details are required", async () => {
  const fields = commit(head, [base], "feat(export): add CSV export");
  const withoutTree = { ...fields, tree: null };
  const adapter = contractAdapter((url) => {
    if (url.endsWith(`/commits/${head}`)) return json(fields);
    return json(commitList({ commits: [withoutTree] }));
  });
  const result = await adapter.readPullRequestCommits(repository, 41, head);
  if (!result.ok) assert.fail(result.reason);
  assert.equal(result.value[0]?.tree, tree);

  const mismatch = contractAdapter((url) => {
    if (url.endsWith(`/commits/${head}`)) return json(commit(head, [base], "different subject"));
    return json(commitList({ commits: [withoutTree] }));
  });
  assert.deepEqual(await mismatch.readPullRequestCommits(repository, 41, head), {
    ok: false,
    reason: "invalid",
  });
});

void test("[RR-015] Given open and mismatched landings, When PR detail is read, Then only exact merged evidence succeeds", async () => {
  const open = contractAdapter((url) => {
    if (url.endsWith(`/pulls/41`)) return json({ ...pull, state: "open", mergeCommitSha: null });
    if (url.endsWith(`/commits/${head}`))
      return json(commit(head, [base], "feat(export): add CSV export"));
    return json({ error: "unexpected" }, 500);
  });
  const openResult = await open.readPullRequest(repository, 41);
  if (!openResult.ok) assert.fail(openResult.reason);
  assert.equal(openResult.value.landing, null);
  assert.deepEqual(openResult.value.originalCommits, []);

  const mismatched = contractAdapter((url) => {
    if (url.endsWith(`/pulls/41`)) return json(pull);
    if (url.endsWith(`/commits/${landing}`))
      return json({ ...commit(landing, [base], "custom"), tree: "f".repeat(40) });
    if (url.endsWith(`/commits/${head}`))
      return json(commit(head, [base], "feat(export): add CSV export"));
    if (url.endsWith(`/pulls/41/commits`)) return json(commitList());
    return json({ error: "unexpected" }, 500);
  });
  assert.deepEqual(await mismatched.readPullRequest(repository, 41), {
    ok: false,
    reason: "invalid",
  });
});

void test("[RR-018] Given duplicate or conflicting pages, When read, Then duplicates are deduplicated or rejected", async () => {
  let detailCall = 0;
  const conflicting = contractAdapter((url) => {
    if (url.endsWith(`/pulls?state=closed`))
      return json({ items: [{ number: 41 }, { number: 41 }], next: null });
    if (url.endsWith(`/pulls/41`)) {
      detailCall++;
      return json(detailCall === 1 ? pull : { ...pull, headSha: "f".repeat(40) });
    }
    return json({ error: "unexpected" }, 500);
  });
  assert.deepEqual(await conflicting.readPullRequestPage({ repository, state: "closed" }), {
    ok: false,
    reason: "invalid",
  });

  const duplicate = contractAdapter((url) => {
    if (url.endsWith(`/pulls?state=closed`))
      return json({ items: [{ number: 41 }, { number: 41 }], next: null });
    if (url.endsWith(`/pulls/41`)) return json(pull);
    return json({ error: "unexpected" }, 500);
  });
  const result = await duplicate.readPullRequestPage({ repository, state: "closed" });
  if (!result.ok) assert.fail(result.reason);
  assert.equal(result.value.items.length, 1);
});

void test("[RR-014] Given invalid cursors, releases, and write scopes, When read, Then failures stay typed", async () => {
  const badCursor = contractAdapter(() => json(commitList({ next: "bad cursor" })));
  assert.deepEqual(await badCursor.readPullRequestCommits(repository, 41, head), {
    ok: false,
    reason: "invalid",
  });

  const badRelease = contractAdapter(() =>
    json({
      releases: [
        {
          id: "release-id",
          tag: "v1.0.0",
          name: "different",
          body: "notes",
          targetOid: sha,
          draft: false,
          prerelease: false,
        },
      ],
      next: null,
    }),
  );
  assert.deepEqual(await badRelease.readReleasePage({ repository }), {
    ok: false,
    reason: "invalid",
  });

  const invalidWrite = contractAdapter(() => json(metadata));
  assert.deepEqual(
    invalidWrite.checkWrite({ operation: "create-draft", repository: "../widget" }),
    { allowed: false, reason: "invalid-request" },
  );
});

void test("[RR-016] Given an exhausted adapter budget, When a transient read occurs, Then the typed budget failure is retained", async () => {
  const adapter = contractAdapter(
    () => new Response(null, { status: 503, headers: { "Retry-After": "1" } }),
    { budgetMs: 1, pause: async () => {} },
  );
  assert.deepEqual(await adapter.readRepository(), { ok: false, reason: "budget-exceeded" });
});

void test("[RR-018] Given message-only or malformed native records, When parsed, Then valid fallback and invalid records are distinct", async () => {
  const messageOnly = contractAdapter(() =>
    json({
      sha: head,
      tree,
      parents: [base],
      message: "feat(export): add CSV export\nbody",
      author: { name: "Alice", email: "alice@example.invalid" },
    }),
  );
  const result = await messageOnly.readCommit(repository, head);
  if (!result.ok) assert.fail(result.reason);
  assert.equal(result.value.subject, "feat(export): add CSV export");

  const missingSubject = contractAdapter(() =>
    json({
      sha: head,
      tree,
      parents: [base],
      author: { name: "Alice", email: "alice@example.invalid" },
    }),
  );
  assert.deepEqual(await missingSubject.readCommit(repository, head), {
    ok: false,
    reason: "invalid",
  });

  const wrongRepository = contractAdapter(() =>
    json({
      repository: "other/widget",
      sha: head,
      tree,
      parents: [base],
      title: "feat(export): add CSV export",
      author: { name: "Alice", email: "alice@example.invalid" },
    }),
  );
  assert.deepEqual(await wrongRepository.readCommit(repository, head), {
    ok: false,
    reason: "invalid",
  });

  const badState = contractAdapter(() => json({ ...pull, state: "invalid" }));
  assert.deepEqual(await badState.readPullRequest(repository, 41), {
    ok: false,
    reason: "invalid",
  });
});

void test("[RR-016] Given invalid page cursors and page identities, When pages are read, Then they fail without following unsafe pagination", async () => {
  const adapter = contractAdapter(() => json(metadata));
  assert.deepEqual(
    await adapter.readPullRequestPage({ repository, state: "closed", cursor: "bad cursor" }),
    { ok: false, reason: "invalid" },
  );
  assert.deepEqual(await adapter.readReleasePage({ repository, cursor: "bad cursor" }), {
    ok: false,
    reason: "invalid",
  });

  const malformed = contractAdapter(() => json({ items: "not-an-array", next: null }));
  assert.deepEqual(await malformed.readPullRequestPage({ repository, state: "closed" }), {
    ok: false,
    reason: "invalid",
  });

  const wrongNumber = contractAdapter((url) => {
    if (url.endsWith(`/pulls?state=closed`)) return json({ items: [{ number: 41 }], next: null });
    if (url.endsWith(`/pulls/41`)) return json({ ...pull, number: 42 });
    return json({ error: "unexpected" }, 500);
  });
  assert.deepEqual(await wrongNumber.readPullRequestPage({ repository, state: "closed" }), {
    ok: false,
    reason: "invalid",
  });

  const wrongListHead = contractAdapter((url) => {
    if (url.endsWith(`/pulls?state=closed`))
      return json({ items: [{ number: 41, headSha: "f".repeat(40) }], next: null });
    if (url.endsWith(`/pulls/41`)) return json(pull);
    return json({ error: "unexpected" }, 500);
  });
  assert.deepEqual(await wrongListHead.readPullRequestPage({ repository, state: "closed" }), {
    ok: false,
    reason: "invalid",
  });
});

void test("[RR-016] Given inconsistent commit pages or duplicate releases, When read, Then incomplete evidence is rejected", async () => {
  const inconsistent = contractAdapter((url) => {
    if (url.endsWith("?cursor=next-1")) return json(commitList({ mergeBaseSha: "f".repeat(40) }));
    return json(commitList({ next: "next-1" }));
  });
  assert.deepEqual(await inconsistent.readPullRequestCommits(repository, 41, head), {
    ok: false,
    reason: "invalid",
  });

  const missingHead = contractAdapter(() =>
    json(commitList({ commits: [commit("f".repeat(40), [base], "other")] })),
  );
  assert.deepEqual(await missingHead.readPullRequestCommits(repository, 41, head), {
    ok: false,
    reason: "invalid",
  });

  const release = {
    id: "release-id",
    tag: "v1.0.0",
    name: "v1.0.0",
    body: "notes",
    targetOid: sha,
    draft: false,
    prerelease: false,
  };
  const duplicateRelease = contractAdapter(() =>
    json({ releases: [release, { ...release, body: "changed" }], next: null }),
  );
  assert.deepEqual(await duplicateRelease.readReleasePage({ repository }), {
    ok: false,
    reason: "invalid",
  });
});

void test("[RR-016] Given non-OK and budget-limited commit lookups, When checked, Then legacy and new failures remain typed", async () => {
  const failed = contractAdapter(() => new Response(null, { status: 500 }), {
    pause: async () => {},
  });
  assert.deepEqual(await failed.commitExists(repository, sha), {
    ok: false,
    reason: "unavailable",
  });

  const limited = contractAdapter(
    () => new Response(null, { status: 503, headers: { "Retry-After": "1" } }),
    { budgetMs: 1, pause: async () => {} },
  );
  assert.deepEqual(await limited.commitExists(repository, sha), {
    ok: false,
    reason: "budget-exceeded",
  });

  const transport = contractAdapter(
    () => {
      throw new TypeError("network down");
    },
    { pause: async () => {} },
  );
  assert.deepEqual(await transport.commitExists(repository, sha), {
    ok: false,
    reason: "unavailable",
  });
});

void test("[RR-018] Given wrong repository or PR identities, When read, Then the adapter rejects the mismatch", async () => {
  const wrongRepository = contractAdapter(() =>
    json({ ...metadata, owner: "other", name: "widget" }),
  );
  assert.deepEqual(await wrongRepository.readRepository(), { ok: false, reason: "invalid" });

  const wrongNumber = contractAdapter(() => json({ ...pull, number: 42 }));
  assert.deepEqual(await wrongNumber.readPullRequest(repository, 41), {
    ok: false,
    reason: "invalid",
  });

  const missingLanding = contractAdapter(() => json({ ...pull, mergeCommitSha: null }));
  assert.deepEqual(await missingLanding.readPullRequest(repository, 41), {
    ok: false,
    reason: "invalid",
  });

  const reusedLanding = contractAdapter((url) => {
    if (url.endsWith(`/pulls/41`)) return json({ ...pull, mergeCommitSha: head });
    if (url.endsWith(`/commits/${head}`))
      return json(commit(head, [base], "feat(export): add CSV export"));
    if (url.endsWith(`/pulls/41/commits`)) return json(commitList());
    return json({ error: "unexpected" }, 500);
  });
  assert.deepEqual(await reusedLanding.readPullRequest(repository, 41), {
    ok: false,
    reason: "invalid",
  });
});

void test("[M3 review] Given conflicting list and detail identities, When a page is read, Then immutable conflicts are rejected", async () => {
  const adapter = contractAdapter((url) => {
    if (url.endsWith(`/pulls?state=closed`))
      return json({
        items: [
          {
            number: 41,
            base: "topic",
            author: "alice",
            head: "feature-export",
            headSha: head,
          },
        ],
        next: null,
      });
    if (url.endsWith(`/pulls/41`))
      return json({ ...pull, base: "main", author: "bob", head: "different-ref" });
    return json({ error: "unexpected" }, 500);
  });
  assert.deepEqual(await adapter.readPullRequestPage({ repository, state: "closed" }), {
    ok: false,
    reason: "invalid",
  });
});

void test("[M3 review] Given an HTTP 206 partial response, When repository metadata is read, Then it is not accepted as complete", async () => {
  const partial = contractAdapter(
    () =>
      new Response(JSON.stringify(metadata), {
        status: 206,
        headers: { "content-type": "application/json" },
      }),
  );
  assert.deepEqual(await partial.readRepository(), { ok: false, reason: "unavailable" });
});

void test("[M3 review] Given conflicting list and detail state, When a page is read, Then the conflict is rejected", async () => {
  const adapter = contractAdapter((url) => {
    if (url.endsWith(`/pulls?state=closed`))
      return json({ items: [{ number: 41, state: "merged", draft: false }], next: null });
    if (url.endsWith(`/pulls/41`)) return json({ ...pull, state: "open" });
    return json({ error: "unexpected" }, 500);
  });
  assert.deepEqual(await adapter.readPullRequestPage({ repository, state: "closed" }), {
    ok: false,
    reason: "invalid",
  });
});

void test("[RR-014] A Source page bounds concurrent detail reads and preserves native order", async () => {
  let active = 0;
  let peak = 0;
  const numbers = [8, 2, 9, 3, 1, 5, 6, 7, 4];
  const adapter = contractAdapter(async (url) => {
    if (url.endsWith("/pulls?state=closed"))
      return json({ items: numbers.map((number) => ({ number })), next: "more" });
    const number = Number(url.split("/").at(-1));
    active++;
    peak = Math.max(peak, active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (number % 2 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    return json({ ...pull, number });
  });
  const result = await adapter.readPullRequestPage({ repository, state: "closed" });
  if (!result.ok) assert.fail(result.reason);
  assert.equal(peak, 4);
  assert.equal(active, 0);
  assert.deepEqual(
    result.value.items.map((item) => item.number),
    numbers,
  );
  assert.equal(result.value.next, "more");
});

void test("[RR-014] A failed detail drains its batch and prevents any partial page or later batch", async () => {
  const requested: number[] = [];
  const adapter = contractAdapter((url) => {
    if (url.endsWith("/pulls?state=closed"))
      return json({ items: [1, 2, 3, 4, 5].map((number) => ({ number })), next: null });
    const number = Number(url.split("/").at(-1));
    requested.push(number);
    return number === 2 ? json({}, 403) : json({ ...pull, number });
  });
  assert.deepEqual(await adapter.readPullRequestPage({ repository, state: "closed" }), {
    ok: false,
    reason: "unauthenticated",
  });
  assert.deepEqual(requested, [1, 2, 3, 4]);
});
