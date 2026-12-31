import assert from "node:assert/strict";
import test from "node:test";

import { decideForgeCas, decideForgeWrite } from "../src/domain/forge/write-policy.ts";
import type {
  ForgeCapabilities,
  ForgeCasObservation,
  ForgeCasRequest,
  ForgeOperationDecision,
  ForgeWriteRequest,
} from "../src/domain/forge/model.ts";

const repository = "acme/widget";
const base = "a".repeat(40);
const head = "b".repeat(40);
const target = "c".repeat(40);
const capabilities: ForgeCapabilities = {
  readRepository: true,
  readPullRequests: true,
  readCommits: true,
  readReleases: true,
  createDraft: true,
  publishRelease: true,
  editPullRequest: true,
  closePullRequest: true,
  namespaceOperations: true,
};

function request(overrides: Partial<ForgeWriteRequest> = {}): ForgeWriteRequest {
  return {
    operation: "create-draft",
    repository,
    releaseBranch: "main",
    proposalBranch: "release/next",
    baseSha: base,
    headSha: head,
    draft: true,
    ...overrides,
  };
}

void test("[RR-017] Given exact draft and publication scopes, When decisions are made, Then only those operations are allowed", () => {
  assert.deepEqual(decideForgeWrite(capabilities, request()), { allowed: true, reason: null });
  assert.deepEqual(
    decideForgeWrite(
      capabilities,
      request({
        operation: "publish-release",
        tag: "v1.2.3",
        targetOid: target,
        releaseId: "release-id",
      }),
    ),
    { allowed: true, reason: null },
  );
});

void test("[RR-017] Given wrong branches, identities, tags, or unsupported operations, When decided, Then it fails closed", () => {
  const cases: readonly {
    readonly request: ForgeWriteRequest;
    readonly reason: ForgeOperationDecision["reason"];
  }[] = [
    { request: request({ releaseBranch: "topic" }), reason: "scope-mismatch" },
    { request: request({ proposalBranch: "main" }), reason: "scope-mismatch" },
    { request: request({ baseSha: "abc" }), reason: "invalid-request" },
    { request: request({ headSha: "d".repeat(64) }), reason: "invalid-request" },
    {
      request: request({
        operation: "publish-release",
        tag: "latest",
        targetOid: target,
        releaseId: "id",
      }),
      reason: "scope-mismatch",
    },
    {
      request: request({
        operation: "publish-release",
        tag: "v1.2.3",
        targetOid: "abc",
        releaseId: "id",
      }),
      reason: "scope-mismatch",
    },
    { request: request({ operation: "edit-pull-request" }), reason: "unsupported" },
    { request: request({ operation: "close-pull-request" }), reason: "unsupported" },
    { request: request({ operation: "namespace-operation" }), reason: "unsupported" },
    { request: request({ repository: "../widget" }), reason: "invalid-request" },
  ];
  for (const item of cases) {
    const decision = decideForgeWrite(capabilities, item.request);
    assert.equal(decision.allowed, false);
    assert.equal(decision.reason, item.reason);
  }
});

void test("[RR-018] Given observed CAS refs, When transitions are decided, Then exact, stale and wrong-scope outcomes are explicit", () => {
  const casRequest: ForgeCasRequest = {
    operation: "create-draft",
    repository,
    ref: "release/next",
    expectedSha: base,
    nextSha: head,
  };
  const observation: ForgeCasObservation = {
    repository,
    ref: "release/next",
    sha: base,
  };
  assert.deepEqual(decideForgeCas(capabilities, casRequest, observation), {
    allowed: true,
    reason: null,
  });
  assert.deepEqual(decideForgeCas(capabilities, casRequest, { ...observation, sha: head }), {
    allowed: false,
    reason: "stale",
  });
  assert.deepEqual(
    decideForgeCas(capabilities, casRequest, { ...observation, repository: "other/widget" }),
    { allowed: false, reason: "scope-mismatch" },
  );
  assert.deepEqual(
    decideForgeCas(capabilities, { ...casRequest, operation: "edit-pull-request" }, observation),
    { allowed: false, reason: "unsupported" },
  );
  assert.deepEqual(
    decideForgeCas(capabilities, { ...casRequest, expectedSha: "abc" }, observation),
    { allowed: false, reason: "invalid-request" },
  );
  assert.deepEqual(
    decideForgeCas(
      capabilities,
      { ...casRequest, operation: "publish-release", ref: "v1.2.3" },
      { ...observation, ref: "v1.2.3" },
    ),
    { allowed: true, reason: null },
  );
});

void test("Ref comparisons distinguish stale values from malformed, cross-scope and unqualified observations", () => {
  const current = { repository, ref: "v1.2.3", sha: base };
  const publication: ForgeCasRequest = {
    operation: "publish-release",
    repository,
    ref: current.ref,
    expectedSha: base,
    nextSha: target,
  };
  for (const [change, reason] of [
    [{ repository: "other/project" }, "scope-mismatch"],
    [{ ref: "v1.2.4" }, "scope-mismatch"],
    [{ sha: "a".repeat(64) }, "invalid-request"],
    [{ sha: "bad" }, "invalid-request"],
    [{ sha: head }, "stale"],
  ] as const)
    assert.deepEqual(decideForgeCas(capabilities, publication, { ...current, ...change }), {
      allowed: false,
      reason,
    });
  assert.deepEqual(decideForgeCas(capabilities, publication, current), {
    allowed: true,
    reason: null,
  });
  for (const tag of ["1.2.3", "v01.0.0", "v2.0.0-rc.1"])
    assert.equal(
      decideForgeCas(capabilities, { ...publication, ref: tag }, { ...current, ref: tag }).reason,
      "scope-mismatch",
    );
  for (const operation of [
    "create-draft",
    "publish-release",
    "edit-pull-request",
    "close-pull-request",
    "namespace-operation",
  ] as const) {
    const denied = { ...capabilities, createDraft: false, publishRelease: false };
    assert.equal(
      decideForgeCas(denied, { ...publication, operation }, current).reason,
      "unsupported",
    );
    assert.equal(decideForgeWrite(denied, request({ operation })).reason, "unsupported");
  }
  const nextSha = "f".repeat(64);
  assert.equal(
    decideForgeCas(capabilities, { ...publication, nextSha }, current).reason,
    "invalid-request",
  );
  assert.equal(
    decideForgeCas(
      capabilities,
      { ...publication, nextSha, expectedSha: nextSha },
      { ...current, sha: nextSha },
    ).allowed,
    true,
  );
  assert.equal(
    decideForgeCas(capabilities, { ...publication, repository: "other" }, current).reason,
    "invalid-request",
  );
  assert.equal(
    decideForgeCas(capabilities, { ...publication, ref: "" }, current).reason,
    "invalid-request",
  );
  assert.equal(
    decideForgeWrite(capabilities, request({ repository: "bad" })).reason,
    "invalid-request",
  );
});
