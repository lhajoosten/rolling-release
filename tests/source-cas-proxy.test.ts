import assert from "node:assert/strict";
import test from "node:test";

import { createSourceCasProxy } from "../src/adapters/source/cas.ts";
import type {
  ForgeCapabilities,
  ForgeCasObservation,
  ForgeCasRequest,
} from "../src/domain/forge/model.ts";

const repository = "acme/widget";
const base = "a".repeat(40);
const head = "b".repeat(40);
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
const request: ForgeCasRequest = {
  operation: "create-draft",
  repository,
  ref: "release/next",
  expectedSha: base,
  nextSha: head,
};
const observation: ForgeCasObservation = { repository, ref: "release/next", sha: base };

void test("[RR-018] Given an observation-only Source CAS proxy, When checked, Then exact and stale observations are decided without writes", async () => {
  const exact = createSourceCasProxy({ capabilities, observe: async () => observation });
  assert.deepEqual(await exact.check(request), { allowed: true, reason: null });

  const stale = createSourceCasProxy({
    capabilities,
    observe: async () => ({ ...observation, sha: head }),
  });
  assert.deepEqual(await stale.check(request), { allowed: false, reason: "stale" });

  const wrongScope = createSourceCasProxy({
    capabilities,
    observe: async () => ({ ...observation, repository: "other/widget" }),
  });
  assert.deepEqual(await wrongScope.check(request), { allowed: false, reason: "scope-mismatch" });

  const unsupported = createSourceCasProxy({ capabilities, observe: async () => observation });
  assert.deepEqual(await unsupported.check({ ...request, operation: "namespace-operation" }), {
    allowed: false,
    reason: "unsupported",
  });
  assert.equal("write" in unsupported, false);
});
