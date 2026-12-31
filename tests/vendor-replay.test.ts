import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCli } from "../src/cli/run.ts";
import { proposalFixture } from "./helpers/proposal-fixture.ts";
import {
  githubCommit,
  githubPull,
  githubRepository,
  githubRelease,
} from "./helpers/github-fixture.ts";

const projectId = "11111111-2222-3333-4444-555555555555";
const repositoryId = "66666666-7777-8888-9999-aaaaaaaaaaaa";
const identity = "01234567-0123-0123-0123-012345678901";
const subject = "feat(export): include the fixture total";
const github = "acme/widget",
  azure = "acme/project/widget";
const adoRoot =
  "https://dev.azure.com/acme/" + projectId + "/_apis/git/repositories/" + repositoryId;

async function history() {
  const f = await proposalFixture({ versions: false });
  const git = f.git,
    base = git("rev-parse", "v1.2.3");
  git("switch", "-c", "feature", base);
  await writeFile(join(f.root, "example.py"), "total=42\n");
  git("add", "example.py");
  git("commit", "-m", subject);
  const head = git("rev-parse", "HEAD"),
    tree = git("rev-parse", "HEAD^{tree}");
  const landing = git("commit-tree", tree, "-p", base, "-m", "custom title without a PR hint");
  git("switch", "--detach", landing);
  git("update-ref", "refs/heads/main", landing);
  git("switch", "main");
  git("branch", "-D", "feature");
  return { f, git, base, head, tree, landing };
}
type Fixture = Awaited<ReturnType<typeof history>>;
function ghRoutes({ base, head, tree, landing }: Fixture) {
  const commit = githubCommit(head, tree, [base], subject);
  const pull = githubPull({
    allowed_merge_methods: undefined,
    base: { ref: "main", sha: base, repo: { full_name: github } },
    head: { ref: "feature", sha: head, repo: { full_name: github } },
    merge_commit_sha: landing,
  });
  return new Map<string, unknown>([
    ["", githubRepository()],
    ["/git/ref/heads/main", { ref: "refs/heads/main", object: { type: "commit", sha: landing } }],
    [
      "/git/matching-refs/tags/v",
      [{ ref: "refs/tags/v1.2.3", object: { type: "commit", sha: base } }],
    ],
    ["/releases", [githubRelease({ target_commitish: "main" })]],
    ["/git/ref/tags/v1.2.3", { ref: "refs/tags/v1.2.3", object: { type: "commit", sha: base } }],
    ["/pulls", [{ ...pull, commits: undefined }]],
    ["/pulls/41", pull],
    ["/pulls/41/commits", [commit]],
    ["/commits/" + head, commit],
    ["/commits/" + landing, githubCommit(landing, tree, [base], "custom title without a PR hint")],
  ]);
}
const page = (item: unknown) => ({ count: 1, value: [item] });
function adoRoutes({ base, head, tree, landing }: Fixture) {
  const pull = {
    repository: { id: repositoryId },
    pullRequestId: 41,
    createdBy: { id: identity },
    status: "completed",
    mergeStatus: "succeeded",
    isDraft: false,
    sourceRefName: "refs/heads/feature",
    targetRefName: "refs/heads/main",
    lastMergeSourceCommit: { commitId: head },
    lastMergeTargetCommit: { commitId: base },
    lastMergeCommit: { commitId: landing },
    completionOptions: { mergeStrategy: "squash" },
  };
  const commit = {
    commitId: head,
    treeId: tree,
    parents: [base],
    comment: subject,
    author: { name: "Fixture", email: "fixture@example.invalid" },
  };

  return new Map<string, unknown>([
    [
      "",
      {
        name: "widget",
        id: repositoryId,
        project: { name: "project", id: projectId, visibility: "private", state: "wellFormed" },
        url: adoRoot,
        isDisabled: false,
        defaultBranch: "refs/heads/main",
      },
    ],
    ["/refs:heads/main", page({ name: "refs/heads/main", objectId: landing })],
    ["/refs:tags/", page({ name: "refs/tags/v1.2.3", objectId: base })],
    ["/pullrequests", page(pull)],
    ["/pullrequests/41", pull],
    ["/pullrequests/41/commits", page({ commitId: head, comment: subject })],
    ["/commits/" + head, commit],
    [
      "/commits/" + landing,
      { ...commit, commitId: landing, comment: "custom title without a PR hint" },
    ],
  ]);
}

for (const provider of ["github", "ado"])
  void test(
    provider + " native read contract binds actual Git and plans only from original subjects",
    async () => {
      const h = await history();
      const isAzure = provider === "ado",
        repository = isAzure ? azure : github;
      const routes = isAzure ? adoRoutes(h) : ghRoutes(h);
      const prefix = isAzure ? adoRoot : "https://api.github.com/repos/" + repository;
      const origin = isAzure
        ? "https://dev.azure.com/acme/project/_git/widget"
        : "https://github.com/acme/widget.git";
      h.git("remote", "set-url", "origin", origin);
      const env = {
        ROLLING_RELEASE_PROVIDER: provider,
        ROLLING_RELEASE_AZURE_PROJECT_ID: projectId,
        ROLLING_RELEASE_AZURE_REPOSITORY_ID: repositoryId,
      };
      const requests: string[] = [];
      let incomplete = false;
      const read: typeof fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input);
        assert.ok(url.href.startsWith(prefix));
        assert.equal(init?.method, "GET");
        assert.equal(init.redirect, "error");
        if (isAzure) assert.equal(url.searchParams.get("api-version"), "7.1");
        const key =
          url.pathname.slice(new URL(prefix).pathname.length) +
          (url.searchParams.has("filter") ? ":" + url.searchParams.get("filter") : "");
        requests.push(key);
        assert.ok(routes.has(key), key);
        return Response.json(routes.get(key), {
          headers: incomplete ? { "x-ms-continuationtoken": "missing" } : {},
        });
      };
      const run = async () => {
        let result = "",
          error = "";
        const code = await runCli(["plan", "--repository", repository, "--live", "--json"], {
          cwd: h.f.root,
          env,
          fetch: read,
          clock: { now: () => new Date("2026-12-31T00:00:00Z") },
          stdout: (s) => {
            result += s;
          },
          stderr: (s) => {
            error += s;
          },
        });
        assert.equal(error, "");
        return { code, plan: JSON.parse(result) };
      };
      try {
        const first = await run();
        assert.equal(first.code, 0, JSON.stringify({ requests, blockers: first.plan.blockers }));
        assert.equal(first.plan.version, "1.3.0");
        assert.equal(first.plan.changes[0].subject, subject);
        assert.ok(
          first.plan.notes.includes(
            isAzure
              ? "dev.azure.com/acme/project/_git/widget/pullrequest/41"
              : "github.com/acme/widget/pull/41",
          ),
        );
        assert.deepEqual(await run(), first);
        if (isAzure) {
          incomplete = true;
          assert.equal((await run()).code, 1);
          incomplete = false;
        }
        const key = "/commits/" + h.landing;
        const original = routes.get(key);
        routes.set(
          key,
          isAzure
            ? {
                ...(original && typeof original === "object" ? original : {}),
                treeId: "d".repeat(40),
              }
            : githubCommit(h.landing, "d".repeat(40), [h.base]),
        );
        assert.equal((await run()).code, 1);
        routes.set(key, original);
        routes.set(
          isAzure ? "/refs:tags/" : "/git/ref/tags/v1.2.3",
          isAzure
            ? { count: 1, value: [{ name: "refs/tags/v1.2.3", objectId: h.head }] }
            : { ref: "refs/tags/v1.2.3", object: { type: "commit", sha: h.head } },
        );
        assert.equal((await run()).code, 1);
        h.git("remote", "set-url", "origin", "https://source.tanstack.com/@acme/widget");
        requests.length = 0;
        assert.equal((await run()).code, 1);
        assert.deepEqual(requests, []);
      } finally {
        await h.f.cleanup();
      }
    },
  );
