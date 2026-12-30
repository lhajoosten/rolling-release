import assert from "node:assert/strict";
import test from "node:test";
import { renderHumanReport } from "../src/cli/format.ts";
import type { DoctorReport } from "../src/domain/doctor/model.ts";

const readyReport: DoctorReport = {
  schemaVersion: 1,
  command: "doctor",
  mode: "read-only",
  observedAt: "2026-12-30T12:00:00.000Z",
  ok: true,
  repository: "acme/widget",
  provider: {
    kind: "source",
    status: "ok",
    capabilities: {
      repository: true,
      branchRules: true,
      tagRules: true,
      releases: true,
      commitLookup: true,
    },
    metadata: {
      id: "repo-id",
      owner: "acme",
      name: "widget",
      visibility: "public",
      objectFormat: "sha1",
      defaultBranch: "main",
      archived: false,
      viewerCanAdminister: true,
    },
  },
  releaseBranch: { name: "main", defaultBranch: "main", matchesDefault: true, exists: true },
  protection: {
    branchRule: {
      pattern: "main",
      requirePull: true,
      requiredChecks: ["hidden:lint-gate/scan"],
      requireUpToDate: true,
      requireLinearHistory: true,
      requiredApprovals: 0,
      dismissStaleApprovals: true,
    },
    tagRule: { pattern: "v*" },
  },
  branchWriteScope: { proposalBranch: "release/next", allowed: true, evidence: "protected-ci" },
  ciIdentity: {
    kind: "source",
    detected: true,
    actor: "lhajoosten",
    repository: "acme/widget",
    sourceRepository: "acme/widget",
    jobId: "job",
    ref: "refs/heads/main",
    sourceRef: "refs/heads/main",
    event: "push",
    sourceRevision: "a".repeat(40),
    contextRevision: "a".repeat(40),
    trust: "protected",
    protectedInvocation: true,
    credentialPresent: true,
    verified: true,
  },
  pin: {
    status: "reachable",
    repository: "lhajoosten/rolling-release",
    commitSha: "a".repeat(40),
    workflowPath: ".source/workflows/rolling-release.ts",
    lockPresent: true,
    lockConsistent: true,
    reachable: true,
  },
  baseline: {
    status: "ok",
    kind: "stable-tag",
    reference: "v1.3.3",
    commitSha: "b".repeat(40),
    reachable: true,
  },
  manifests: { status: "ok", files: ["package.json"], directories: {} },
  registry: { enabled: false, status: "disabled", repository: null, credentialPresent: false },
  legacyReview: { present: false, migrationRequired: false },
  blockers: [],
};

void test("Given a ready report, When rendered for humans, Then every populated field shows its positive form", () => {
  const output = renderHumanReport(readyReport);

  assert.match(output, /^Status: OK$/mu);
  assert.match(output, /Branch protection: main/u);
  assert.match(output, /Tag protection: v\*/u);
  assert.match(output, /Branch write scope: yes \(release\/next\)/u);
  assert.match(output, /CI identity: source \(verified: yes\)/u);
  assert.match(output, new RegExp(String.raw`Pin: reachable \(${"a".repeat(40)}\)`));
  assert.match(output, /Baseline: ok \(v1\.3\.3\)/u);
  assert.match(output, /Legacy review: absent/u);
  assert.doesNotMatch(output, /Blockers:/u);
});

void test("Given a blocked report with absent rules and evidence, When rendered, Then it shows BLOCKED, missing markers and the blocker list", () => {
  const blocked: DoctorReport = {
    ...readyReport,
    ok: false,
    releaseBranch: { name: "main", defaultBranch: null, matchesDefault: false, exists: false },
    protection: { branchRule: null, tagRule: null },
    branchWriteScope: { proposalBranch: "release/next", allowed: false, evidence: "unknown" },
    ciIdentity: { ...readyReport.ciIdentity, verified: false },
    pin: { ...readyReport.pin, status: "missing", commitSha: null },
    baseline: { status: "missing", kind: null, reference: null, commitSha: null, reachable: false },
    legacyReview: { present: true, migrationRequired: true },
    blockers: [
      {
        code: "PIN_MISSING",
        area: "pin",
        message: "No Rolling Release source pin was found in the workflow imports.",
      },
    ],
  };

  const output = renderHumanReport(blocked);

  assert.match(output, /^Status: BLOCKED$/mu);
  assert.match(output, /Release branch: main \(exists: no, default: no\)/u);
  assert.match(output, /^Branch protection: missing$/mu);
  assert.match(output, /^Tag protection: missing$/mu);
  assert.match(output, /Branch write scope: no/u);
  assert.match(output, /CI identity: source \(verified: no\)/u);
  assert.match(output, /^Pin: missing$/mu);
  assert.match(output, /^Baseline: missing$/mu);
  assert.match(output, /Legacy review: present \(migration required\)/u);
  assert.match(output, /^Blockers:$/mu);
  assert.match(output, /^- PIN_MISSING \[pin\]: No Rolling Release source pin/mu);
});
