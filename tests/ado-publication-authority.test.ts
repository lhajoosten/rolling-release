import assert from "node:assert/strict";
import test from "node:test";
import { createAzurePublicationAuthorityPort } from "../src/adapters/ado/publication-authority.ts";
import type { ReleasePublicationAuthorityRequest } from "../src/ports/publication.ts";
import { publicationInput } from "./helpers/publication-fixture.ts";

const org = "acme",
  project = "rr-v2-qualification",
  projectId = "00000000-0000-4000-8000-000000000002",
  repositoryId = "00000000-0000-4000-8000-000000000003",
  buildId = "00000000-0000-4000-8000-000000000001",
  prId = 51;
const main = "e".repeat(40),
  head = "c".repeat(40),
  parent = "b".repeat(40),
  tree = "d".repeat(40);
function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected record");
  return Object.fromEntries(Object.entries(value));
}
const reviewerType = "fa4e907d-c16b-4a4c-9dfa-4906e5d171dd";
function setup(overrides: Record<string, unknown> = {}) {
  const input = publicationInput();
  const evidence = {
    ...input,
    proposal: {
      ...input.proposal,
      repository: `${org}/${project}/rr-v2-qualification`,
      head,
      tree,
    },
    landing: {
      ...input.landing,
      repository: `${org}/${project}/rr-v2-qualification`,
      head,
      sha: main,
      tree,
      parents: [parent],
      previousMain: parent,
      requiredApprovals: 0,
      approvals: [],
      mergeMethod: "squash" as const,
    },
  };
  const policy = {
    id: 22,
    isEnabled: true,
    isBlocking: true,
    type: { id: reviewerType },
    settings: {
      minimumApproverCount: 0,
      scope: [
        { repositoryId, refName: "refs/heads/main", matchKind: "Exact" },
        { repositoryId, refName: "refs/heads/rr-preview/next", matchKind: "Exact" },
      ],
    },
  };
  const values: Record<string, unknown> = {
    connection: { authenticatedUser: { id: buildId } },
    repo: {
      id: repositoryId,
      name: "rr-v2-qualification",
      project: { id: projectId, name: project },
      defaultBranch: "refs/heads/main",
      isDisabled: false,
    },
    refs: {
      count: 2,
      value: [
        { name: "refs/heads/main", objectId: main },
        { name: "refs/heads/rr-preview/next", objectId: head },
      ],
    },
    pr: {
      pullRequestId: prId,
      repository: { id: repositoryId },
      status: "completed",
      mergeStatus: "succeeded",
      isDraft: false,
      sourceRefName: "refs/heads/rr-preview/next",
      targetRefName: "refs/heads/main",
      title: evidence.proposal.title,
      description: evidence.proposal.body,
      lastMergeSourceCommit: { commitId: head },
      lastMergeTargetCommit: { commitId: parent },
      lastMergeCommit: { commitId: main },
      closedBy: { id: "a".repeat(36), displayName: "Reviewer" },
      completionOptions: { mergeStrategy: "squash" },
    },
    commit: { commitId: main, treeId: tree, parents: [parent] },
    configs: { count: 1, value: [policy] },
    evaluations: { count: 1, value: [{ configuration: { id: 22 }, status: "approved" }] },
    ...overrides,
  };
  const fetcher = async (url: string | URL | Request) => {
    const s = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    let value: unknown;
    if (s.includes("/_apis/connectionData")) value = values.connection;
    else if (s.includes("/_apis/git/repositories/" + repositoryId + "/pullrequests/" + prId))
      value = values.pr;
    else if (s.includes("/_apis/git/repositories/" + repositoryId + "/commits/"))
      value = values.commit;
    else if (s.includes("/_apis/git/repositories/" + repositoryId + "/refs")) value = values.refs;
    else if (s.endsWith("/_apis/git/repositories/" + repositoryId + "?api-version=7.1"))
      value = values.repo;
    else if (s.includes("/_apis/policy/configurations")) value = values.configs;
    else if (s.includes("/_apis/policy/evaluations")) value = values.evaluations;
    else return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const port = createAzurePublicationAuthorityPort({
    organization: org,
    project,
    projectId,
    repositoryId,
    repository: `${org}/${project}/rr-v2-qualification`,
    expectedBuildServiceId: buildId,
    pullRequestId: prId,
    sourceRefName: "refs/heads/rr-preview/next",
    accessToken: "test-only",
    fetch: fetcher,
  });
  const request: ReleasePublicationAuthorityRequest = {
    repository: `${org}/${project}/rr-v2-qualification`,
    landingSha: main,
    previousMain: parent,
    protectedHead: main,
    evidence,
  };
  return { port, request, values, policy };
}
void test("Azure publication authority verifies exact identity, completed PR, landing ancestry, tree and zero-approval policy", async () => {
  const f = setup();
  assert.equal(await f.port.readProtectedHead(f.request.repository), main);
  assert.equal(await f.port.check(f.request), true);
});
void test("Azure publication authority fails closed on wrong service identity", async () => {
  const f = setup({ connection: { authenticatedUser: { id: "a".repeat(36) } } });
  assert.equal(await f.port.check(f.request), false);
});
void test("Azure publication authority rejects a different proposal head or landing parent", async () => {
  const f = setup();
  f.values.pr = { ...asRecord(f.values.pr), lastMergeSourceCommit: { commitId: "f".repeat(40) } };
  assert.equal(await f.port.check(f.request), false);
  const g = setup();
  g.values.commit = { ...asRecord(g.values.commit), parents: ["f".repeat(40)] };
  assert.equal(await g.port.check(g.request), false);
});
void test("Azure publication authority rejects nonzero current minimum reviewers and unresolved required checks", async () => {
  const f = setup();
  f.values.configs = {
    count: 1,
    value: [{ ...f.policy, settings: { ...f.policy.settings, minimumApproverCount: 1 } }],
  };
  assert.equal(await f.port.check(f.request), false);
  const g = setup();
  g.values.evaluations = { count: 1, value: [{ configuration: { id: 22 }, status: "queued" }] };
  assert.equal(await g.port.check(g.request), false);
});
void test("Azure publication authority rejects a PR body that differs from immutable proposal notes", async () => {
  const f = setup();
  f.values.pr = { ...asRecord(f.values.pr), description: "different notes" };
  assert.equal(await f.port.check(f.request), false);
});
