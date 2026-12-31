import assert from "node:assert/strict";
import { configuredRepository } from "../src/cli/compose.ts";
import test from "node:test";

import { createGithubForgePort } from "../src/adapters/github/forge.ts";
import {
  associateForgePullRequest,
  ForgeAssociationError,
} from "../src/domain/forge/association.ts";
import {
  githubBase,
  githubCommit,
  githubFetch,
  githubHead,
  githubLanding,
  githubPull,
  githubRelease,
  githubRepository,
  githubTree,
} from "./helpers/github-fixture.ts";

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

void test("M7 GitHub repository and commit reads normalize native identities", async () => {
  const port = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      if (url.pathname === "/repos/acme/widget") return json(githubRepository());
      if (url.pathname === `/repos/acme/widget/commits/${githubHead}`)
        return json(githubCommit(githubHead, githubTree, [githubBase]));
      return json({}, 404);
    }),
  });

  const repository = await port.readRepository();
  const commit = await port.readCommit("acme/widget", githubHead);

  assert.equal(repository.ok, true);
  if (repository.ok) {
    assert.equal(repository.value.owner, "acme");
    assert.equal(repository.value.objectFormat, "sha1");
  }
  assert.equal(commit.ok, true);
  if (commit.ok) {
    assert.equal(commit.value.sha, githubHead);
    assert.equal(commit.value.tree, githubTree);
    assert.equal(commit.value.subject, "feat(export): add CSV export");
  }
});

void test("M7 merged squash evidence retains original commit subjects and native landing", async () => {
  const port = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      if (url.pathname === "/repos/acme/widget/pulls/41") return json(githubPull());
      if (url.pathname === `/repos/acme/widget/commits/${githubHead}`)
        return json(githubCommit(githubHead, githubTree, [githubBase]));
      if (url.pathname === `/repos/acme/widget/commits/${githubLanding}`)
        return json(
          githubCommit(githubLanding, githubTree, [githubBase], "chore(release): v1.3.0"),
        );
      if (url.pathname === "/repos/acme/widget/pulls/41/commits")
        return json([githubCommit(githubHead, githubTree, [githubBase])]);
      return json({}, 404);
    }),
  });

  const result = await port.readPullRequest("acme/widget", 41);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.landing?.sha, githubLanding);
  assert.equal(result.value.originalCommits.length, 1);
  assert.equal(result.value.originalCommits[0]?.subject, "feat(export): add CSV export");
  const associated = associateForgePullRequest(result.value, "acme/widget");
  assert.equal(associated.landingKind, "squash");
  assert.equal(associated.originalCommits[0]?.subject, "feat(export): add CSV export");
});

void test("M7 merge and rebase mappings are not inferred from PR titles", async () => {
  const port = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      if (url.pathname === "/repos/acme/widget/pulls/41")
        return json(githubPull({ allowed_merge_methods: undefined }));
      if (url.pathname === `/repos/acme/widget/commits/${githubHead}`)
        return json(githubCommit(githubHead, githubTree, [githubBase]));
      if (url.pathname === `/repos/acme/widget/commits/${githubLanding}`)
        return json(
          githubCommit(
            githubLanding,
            githubTree,
            [githubBase, githubHead],
            "Merge pull request #41",
          ),
        );
      if (url.pathname === "/repos/acme/widget/pulls/41/commits")
        return json([githubCommit(githubHead, githubTree, [githubBase])]);
      return json({}, 404);
    }),
  });

  const result = await port.readPullRequest("acme/widget", 41);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const associated = associateForgePullRequest(result.value, "acme/widget");
  assert.equal(associated.landingKind, "merge");
});

void test("M7 open PR with a synthetic merge SHA is never a landing", async () => {
  const paths: string[] = [];
  const port = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      paths.push(url.pathname);
      if (url.pathname === "/repos/acme/widget/pulls/41")
        return json(
          githubPull({ state: "open", merged_at: null, merge_commit_sha: githubLanding }),
        );
      return json({}, 404);
    }),
  });

  const result = await port.readPullRequest("acme/widget", 41);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.state, "open");
    assert.equal(result.value.landing, null);
    assert.equal(result.value.originalCommits.length, 0);
  }
  if (result.ok)
    assert.throws(
      () => associateForgePullRequest(result.value, "acme/widget"),
      ForgeAssociationError,
    );
  else assert.fail("open pull request read failed");
  assert.equal(paths.includes(`/repos/acme/widget/commits/${githubLanding}`), false);
});

void test("M7 rebase ambiguity and truncated commit lists fail closed", async () => {
  const rebase = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      if (url.pathname === "/repos/acme/widget/pulls/41")
        return json(githubPull({ allowed_merge_methods: ["rebase"] }));
      return json({}, 404);
    }),
  });
  const ambiguous = await rebase.readPullRequest("acme/widget", 41);
  assert.equal(ambiguous.ok, false);
  if (!ambiguous.ok) assert.equal(ambiguous.reason, "invalid");

  const truncated = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      if (url.pathname === "/repos/acme/widget/pulls/41") return json(githubPull({ commits: 2 }));
      if (url.pathname === `/repos/acme/widget/commits/${githubHead}`)
        return json(githubCommit(githubHead, githubTree, [githubBase]));
      if (url.pathname === `/repos/acme/widget/commits/${githubLanding}`)
        return json(githubCommit(githubLanding, githubTree, [githubBase]));
      if (url.pathname === "/repos/acme/widget/pulls/41/commits")
        return json([githubCommit(githubHead, githubTree, [githubBase])]);
      return json({}, 404);
    }),
  });
  const incomplete = await truncated.readPullRequest("acme/widget", 41);
  assert.equal(incomplete.ok, false);
  if (!incomplete.ok) assert.equal(incomplete.reason, "invalid");
});

void test("M7 pagination, partial responses and transient failures stay bounded", async () => {
  let repositoryCalls = 0;
  const port = createGithubForgePort({
    repository: "acme/widget",
    budgetMs: 2_000,
    pause: async () => undefined,
    jitter: false,
    random: () => 0,
    fetch: githubFetch((url) => {
      if (url.pathname === "/repos/acme/widget") {
        repositoryCalls++;
        if (repositoryCalls === 1) return json({}, 429, { "retry-after": "0" });
        return json(githubRepository());
      }
      if (url.pathname === "/repos/acme/widget/pulls") {
        if (url.searchParams.get("page") === "2") return json([], 200);
        return json([githubPull()], 200, {
          link: '<https://api.github.com/repos/acme/widget/pulls?page=2>; rel="next"',
        });
      }
      if (url.pathname === "/repos/acme/widget/pulls/41") return json(githubPull());
      return json({}, 404);
    }),
  });

  const retry = await port.readRepository();
  const first = await port.readPullRequestPage({ repository: "acme/widget", state: "closed" });
  const second =
    first.ok && first.value.next !== null
      ? await port.readPullRequestPage({
          repository: "acme/widget",
          state: "closed",
          cursor: first.value.next,
        })
      : null;

  assert.equal(retry.ok, true);
  assert.equal(repositoryCalls, 2);
  assert.equal(first.ok, true);
  if (first.ok) assert.equal(first.value.next, "2");
  assert.notEqual(second, null);
  if (second?.ok === true) assert.equal(second.value.next, null);
});

void test("M7 malformed, partial and conflicting responses fail closed", async () => {
  const partial = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch(() => json(githubRepository(), 206)),
  });
  const malformed = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch(() => json({ unexpected: true })),
  });

  assert.equal((await partial.readRepository()).ok, false);
  assert.equal((await malformed.readRepository()).ok, false);
});

void test("M7 503 and transport failures retry only bounded reads", async () => {
  let calls = 0;
  const port = createGithubForgePort({
    repository: "acme/widget",
    pause: async () => undefined,
    jitter: false,
    random: () => 0,
    fetch: githubFetch(() => {
      calls++;
      if (calls === 1) return json({}, 503);
      if (calls === 2)
        throw new TypeError("socket reset", {
          cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
        });
      return json(githubRepository());
    }),
  });

  const result = await port.readRepository();
  assert.equal(result.ok, true);
  assert.equal(calls, 3);
});

void test("M7 release reads preserve exact targets and writes remain unsupported", async () => {
  const port = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      if (url.pathname === "/repos/acme/widget/releases") return json([githubRelease()]);
      return json({}, 404);
    }),
  });

  const releases = await port.readReleasePage({ repository: "acme/widget" });
  const draft = port.checkWrite({
    operation: "create-draft",
    repository: "acme/widget",
    releaseBranch: "main",
    proposalBranch: "release/next",
    baseSha: githubBase,
    headSha: githubHead,
    draft: true,
  });
  const release = port.checkWrite({
    operation: "publish-release",
    repository: "acme/widget",
    tag: "v1.3.0",
    targetOid: githubLanding,
    releaseId: "release-1",
  });

  assert.equal(releases.ok, true);
  if (releases.ok) {
    assert.equal(releases.value.items[0]?.targetOid, githubBase);
    assert.equal(releases.value.items[0]?.tag, "v1.2.3");
  }
  assert.equal(draft.allowed, false);
  assert.equal(draft.reason, "unsupported");
  assert.equal(release.allowed, false);
  assert.equal(release.reason, "unsupported");
});

void test("M7 native list omits commit count and accepts null body but merged detail requires the exact count", async () => {
  const item = githubPull({ commits: undefined, body: null, allowed_merge_methods: undefined });
  const port = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => json(url.pathname.endsWith("/pulls") ? [item] : item)),
  });
  const page = await port.readPullRequestPage({ repository: "acme/widget", state: "closed" });
  assert.equal(page.ok, true);
  assert.equal(page.value.items[0]?.number, 41);
  assert.equal((await port.readPullRequest("acme/widget", 41)).ok, false);
});

void test("M7 explicit provider never borrows the other forge repository", () => {
  assert.equal(configuredRepository(undefined, { TSS_REPO: "acme/source" }, "github"), undefined);
  assert.equal(
    configuredRepository(undefined, { GITHUB_REPOSITORY: "acme/github" }, "source"),
    undefined,
  );
});

void test("M7 GitHub rejects a release tag assigned to two IDs across pages", async () => {
  const port = createGithubForgePort({
    repository: "acme/widget",
    fetch: githubFetch((url) => {
      const first = url.searchParams.get("page") === "1";
      return json(
        [githubRelease({ id: first ? 7 : 8 })],
        200,
        first
          ? { link: '<https://api.github.com/repos/acme/widget/releases?page=2>; rel="next"' }
          : {},
      );
    }),
  });
  assert.deepEqual(await port.readReleases(), { ok: false, reason: "invalid" });
});
