import assert from "node:assert/strict";
import test from "node:test";
import {
  makeImmutableProposal,
  type ImmutableProposalRecord,
} from "../src/domain/proposal/lifecycle.ts";
import { createSourceProposalLifecyclePort } from "../src/adapters/source/lifecycle.ts";
import { createSourcePublicationAuthorityPort } from "../src/adapters/source/publication.ts";
import type { ProposalManifest } from "../src/domain/proposal/model.ts";
import type { PlannedReleasePlan } from "../src/domain/release-plan/model.ts";
import type { ProposalCreateRequest } from "../src/ports/lifecycle.ts";
import type { ReleasePublicationAuthorityRequest } from "../src/ports/publication.ts";

const repository = "lhajoosten/rr-v2-qualification";
const baseline = "a".repeat(40);
const source = "b".repeat(40);
const head = "c".repeat(40);
const tree = "d".repeat(40);
const configDigest = `sha256:${"e".repeat(64)}`;

function manifest(): ProposalManifest {
  return {
    schemaVersion: 1,
    command: "propose",
    mode: "generate",
    repository,
    provider: "source",
    releaseBranch: "main",
    producer: source,
    source,
    date: "2026-12-30",
    objectFormat: "sha1",
    publishImage: false,
    plan: {
      digest: `sha256:${"f".repeat(64)}`,
      version: "0.3.0",
      baseline: { kind: "stable-tag", reference: "v0.2.0", commitSha: baseline, version: "0.2.0" },
    },
    scope: { node: "", python: null, cargo: null },
    inputs: [{ path: "package.json", oid: baseline, sha256: "1".repeat(64) }],
    files: [
      {
        path: "package.json",
        mode: "regular",
        inputOid: baseline,
        inputSha256: "1".repeat(64),
        outputOid: head,
        outputSha256: "2".repeat(64),
        lineEndings: { input: "lf", output: "lf" },
      },
    ],
    tree: {
      oid: tree,
      entries: [{ path: "package.json", mode: "regular", oid: head }],
      digest: `sha256:${"3".repeat(64)}`,
    },
    validation: [],
    head,
  };
}
function plan(): PlannedReleasePlan {
  return {
    schemaVersion: 1,
    command: "plan",
    mode: "read-only",
    repository,
    provider: "source",
    releaseBranch: "main",
    producer: source,
    source,
    date: "2026-12-30",
    objectFormat: "sha1",
    baseline: manifest().plan.baseline,
    range: [source],
    digest: manifest().plan.digest,
    status: "planned",
    version: "0.3.0",
    title: "chore(release): v0.3.0",
    notes: "## v0.3.0",
    changelog: "# Changelog",
    changes: [],
    blockers: [],
  };
}
function desired(): ImmutableProposalRecord {
  return makeImmutableProposal(manifest(), plan(), configDigest);
}
const canary = {
  repositoryId: "00000000-0000-4000-8000-000000000005",
  installationId: "00000000-0000-4000-8000-000000000006",
};
const secret = "tsk_test_fixture_not_a_real_secret";
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mockSource() {
  let pull: Record<string, unknown> | null = null;
  let merged: Record<string, unknown> | null = null;
  let number = 0;
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url, init = {}) => {
    const parsed = new URL(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
    const path = parsed.pathname.replace("/api/v1/", "");
    const method = init.method ?? "GET";
    calls.push(method + " " + path);
    if (path.startsWith("app/installs/"))
      return json({
        token: "short-lived-installation-token",
        expiresAt: Date.now() + 30 * 60_000,
        repos: "all",
        actions: [
          "contents:read",
          "contents:write",
          "pulls:read",
          "pulls:create",
          "surfaces:write",
        ],
      });
    if (path === "repos/" + repository)
      return json({
        id: "00000000-0000-4000-8000-000000000005",
        defaultBranch: "main",
        visibility: "private",
      });
    if (path === "repos/" + repository + "/commits/main") return json({ sha: source });
    if (path === "repos/" + repository + "/commits/" + head)
      return json({ sha: head, tree, parents: [source] });
    if (path === "repos/" + repository + "/pulls" && method === "GET") {
      const state = parsed.searchParams.get("state");
      if (state === "closed") return json({ items: merged ? [{ number }] : [], next: null });
      return json({ items: pull ? [{ number }] : [], next: null });
    }
    if (path === "repos/" + repository + "/commits/" + "f".repeat(40))
      return json({ sha: "f".repeat(40), tree, parents: [source] });
    if (path === "repos/" + repository + "/commits/" + head)
      return json({ sha: head, tree, parents: [source] });
    if (path === "repos/" + repository + "/pulls" && method === "POST") {
      number = 328;
      const decoded: unknown = typeof init.body === "string" ? JSON.parse(init.body) : {};
      const body = isObjectRecord(decoded) ? decoded : {};
      pull = {
        number,
        state: "open",
        draft: true,
        author: "rolling-release[app]",
        headRepo: repository,
        base: "main",
        head: "rr-probe/v0.2.1-native",
        headSha: head,
        baseSha: source,
        title: body.title,
        body: body.body,
        mergeCommitSha: null,
      };
      return json({ number });
    }
    if (path === "repos/" + repository + "/pulls/" + number && pull) return json(merged ?? pull);
    throw new Error("Unexpected Source API request " + method + " " + path);
  };
  return {
    request: fetcher,
    calls,
    author(value: string) {
      if (pull) pull.author = value;
    },
    setMerged() {
      if (pull)
        merged = {
          ...pull,
          state: "merged",
          draft: false,
          mergeCommitSha: "f".repeat(40),
          mergedBy: "lhajoosten",
        };
    },
  };
}
function createRequest(record: ImmutableProposalRecord): ProposalCreateRequest {
  return {
    record,
    pullRequestBody: "Review the exact v2 proposal before merge.",
    idempotencyKey: "test-key",
  };
}

void test("V2 Source App creates and reads back only its exact private App-authored draft", async () => {
  const mock = mockSource();
  const lifecycle = createSourceProposalLifecyclePort({ ...canary, secret, request: mock.request });
  assert.equal(lifecycle.capabilities.atomicCreate, false);
  const record = desired();
  const created = await lifecycle.create(createRequest(record));
  assert.equal(created.status, "created");
  if (created.status !== "created") return;
  assert.deepEqual(created.proposal, record);
  const observed = await lifecycle.observe({ repository, stream: "release/next" });
  assert.deepEqual(observed, { state: "present", proposal: record });
  const replay = await lifecycle.create(createRequest(record));
  assert.equal(replay.status, "existing");
  assert.equal(
    mock.calls.filter((call) => call === "POST repos/" + repository + "/pulls").length,
    1,
  );
});

void test("V2 Source App refuses a conflicting native actor and never enables atomic creation", async () => {
  const mock = mockSource();
  const lifecycle = createSourceProposalLifecyclePort({ ...canary, secret, request: mock.request });
  const record = desired();
  await lifecycle.create(createRequest(record));
  mock.author("tanstack-source");
  const observed = await lifecycle.observe({ repository, stream: "release/next" });
  assert.equal(observed.state, "unknown");
  const conflicted = await lifecycle.create(createRequest(record));
  assert.equal(conflicted.status, "conflict");
});

void test("V2 Source App publication authority binds only its exact App-authored human landing", async () => {
  const mock = mockSource();
  const lifecycle = createSourceProposalLifecyclePort({ ...canary, secret, request: mock.request });
  const record = desired();
  await lifecycle.create(createRequest(record));
  mock.setMerged();
  const authority = createSourcePublicationAuthorityPort({
    ...canary,
    secret,
    request: mock.request,
  });
  const request: ReleasePublicationAuthorityRequest = {
    repository,
    landingSha: "f".repeat(40),
    previousMain: source,
    protectedHead: "f".repeat(40),
    evidence: {
      proposal: record,
      landing: {
        provider: "source",
        repository,
        base: "main",
        head: "rr-probe/v0.2.1-native",
        sha: "f".repeat(40),
        tree,
        parents: [source],
        subject: record.title,
        body: "",
        mergeMethod: "squash",
        previousMain: source,
        merger: "lhajoosten",
        author: "rolling-release[app]",
        gitAuthor: { name: "Reviewer", email: "reviewer@example.invalid" },
        humanMerge: true,
        requiredChecks: [],
        checks: [],
        requiredApprovals: 0,
        approvals: [],
        dismissedApprovals: false,
      },
    },
  };
  assert.equal(await authority.check(request), true);
  mock.author("tanstack-source");
  mock.setMerged();
  assert.equal(await authority.check(request), false);
});
