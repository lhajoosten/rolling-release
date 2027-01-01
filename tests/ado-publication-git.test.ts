import assert from "node:assert/strict";
import test from "node:test";
import { createAzurePublicationGitPort } from "../src/adapters/ado/publication-git.ts";

const organization = "acme",
  projectId = "00000000-0000-4000-8000-000000000002",
  repositoryId = "00000000-0000-4000-8000-000000000003",
  repository = "acme/rr-v2-qualification/rr-v2-qualification";
const ancestor = "a".repeat(40),
  middle = "b".repeat(40),
  descendant = "c".repeat(40),
  tree = "d".repeat(40);
void test("Azure Git corroboration reads exact commit objects and walks native parents without writes", async () => {
  const calls: string[] = [];
  const objects: Record<string, unknown> = {
    [descendant]: {
      commitId: descendant,
      treeId: tree,
      parents: [middle],
      comment: "landing",
      author: { name: "Reviewer", email: "reviewer@example.invalid" },
    },
    [middle]: {
      commitId: middle,
      treeId: tree,
      parents: [ancestor],
      comment: "proposal",
      author: { name: "Reviewer", email: "reviewer@example.invalid" },
    },
    [ancestor]: {
      commitId: ancestor,
      treeId: tree,
      parents: [],
      comment: "baseline",
      author: { name: "Reviewer", email: "reviewer@example.invalid" },
    },
  };
  const fetcher: typeof fetch = async (input, init) => {
    calls.push(init?.method ?? "GET");
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      sha = Object.keys(objects).find((id) => url.includes("/commits/" + id));
    return sha ? Response.json(objects[sha]) : new Response("{}", { status: 404 });
  };
  const git = createAzurePublicationGitPort({
    organization,
    projectId,
    repositoryId,
    repository,
    accessToken: "test-only",
    fetch: fetcher,
  });
  const commit = await git.readCommit(descendant);
  assert.equal(commit?.tree, tree);
  assert.deepEqual(commit?.parents, [middle]);
  assert.equal(await git.isAncestor(ancestor, descendant), true);
  assert.equal(await git.isAncestor("e".repeat(40), descendant), false);
  assert.ok(calls.length > 0);
  assert.ok(calls.every((method) => method === "GET"));
});
