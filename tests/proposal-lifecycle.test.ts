import assert from "node:assert/strict";
import test from "node:test";

import {
  makeImmutableProposal,
  proposalIdempotencyKey,
  releaseConfigDigest,
  reconcileProposalObservation,
  type ImmutableProposalRecord,
  type ProposalLifecycleCapabilities,
  type ProposalObservation,
} from "../src/domain/proposal/lifecycle.ts";
import { reconcileProposalLifecycle } from "../src/application/proposal-lifecycle.ts";
import { createSourceProposalLifecyclePort } from "../src/adapters/source/lifecycle.ts";
import type { ProposalManifest } from "../src/domain/proposal/model.ts";
import type { PlannedReleasePlan } from "../src/domain/release-plan/model.ts";
import type { ProposalCreateResult, ProposalLifecyclePort } from "../src/ports/lifecycle.ts";

function draft(record: ImmutableProposalRecord) {
  return { record, pullRequestBody: "Synthetic review" };
}

const repository = "acme/widget";
const baseline = "a".repeat(40);
const source = "b".repeat(40);
const head = "c".repeat(40);
const tree = "d".repeat(40);
const configDigest = `sha256:${"e".repeat(64)}`;

const qualified: ProposalLifecycleCapabilities = {
  createDraft: true,
  atomicCreate: true,
  immutableRefs: true,
  consistentReads: true,
  closePullRequest: false,
};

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
      version: "1.3.0",
      baseline: {
        kind: "stable-tag",
        reference: "v1.2.3",
        commitSha: baseline,
        version: "1.2.3",
      },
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
    version: "1.3.0",
    title: "chore(release): v1.3.0",
    notes: "[v1.3.0] - [2026-12-30]\n---\n## Summary\nDeterministic.\n",
    changelog: "# Changelog\n",
    changes: [],
    blockers: [],
  };
}

function desired(): ImmutableProposalRecord {
  return makeImmutableProposal(manifest(), plan(), configDigest);
}

function observation(value: ProposalObservation): ProposalObservation {
  return value;
}

function port(
  observations: readonly ProposalObservation[],
  create: (request: {
    readonly record: ImmutableProposalRecord;
    readonly idempotencyKey: string;
  }) => ProposalCreateResult,
  capabilities: ProposalLifecycleCapabilities = qualified,
): {
  readonly port: ProposalLifecyclePort;
  readonly creates: readonly {
    readonly record: ImmutableProposalRecord;
    readonly idempotencyKey: string;
  }[];
} {
  const creates: {
    readonly record: ImmutableProposalRecord;
    readonly idempotencyKey: string;
  }[] = [];
  let index = 0;
  return {
    creates,
    port: {
      capabilities,
      readProtectedHead: async () => source,
      observePublication: async () => ({ pending: false }),
      observe: async () =>
        observations[Math.min(index++, observations.length - 1)] ??
        observation({ state: "unknown" }),
      create: async (request) => {
        creates.push(request);
        return create(request);
      },
    },
  };
}

void test("M4 immutable identity is deterministic and binds the exact head, tree, config and plan", () => {
  const first = desired();
  const second = desired();

  assert.deepEqual(first, second);
  assert.equal(first.title, "chore(release): v1.3.0");
  assert.equal(first.head, head);
  assert.equal(first.tree, tree);
  assert.equal(first.configDigest, configDigest);
  assert.equal(first.planDigest, manifest().plan.digest);
  assert.equal(proposalIdempotencyKey(first), proposalIdempotencyKey(second));
  const changed = makeImmutableProposal(
    { ...manifest(), head: "e".repeat(40) },
    plan(),
    configDigest,
  );
  assert.notEqual(first.id, changed.id);
  assert.equal(proposalIdempotencyKey(first), proposalIdempotencyKey(changed));
});

void test("M4 absent proven state creates once and verifies the exact immutable record", async () => {
  const record = desired();
  const created = port(
    [observation({ state: "absent" }), observation({ state: "present", proposal: record })],
    () => ({ status: "created", proposal: record }),
  );

  const result = await reconcileProposalLifecycle(draft(record), async () => source, created.port);

  assert.equal(result.status, "proposed");
  assert.equal(result.action, "created");
  assert.equal(created.creates.length, 1);
  assert.equal(created.creates[0]?.idempotencyKey, proposalIdempotencyKey(record));
});

void test("M4 an existing exact proposal is a no-op and never rewritten", async () => {
  const record = desired();
  const existing = port([observation({ state: "present", proposal: record })], () => {
    throw new Error("create must not be called");
  });

  const result = await reconcileProposalLifecycle(draft(record), async () => source, existing.port);

  assert.equal(result.status, "proposed");
  assert.equal(result.action, "existing");
  assert.equal(existing.creates.length, 0);
});

void test("M4 a lost create response is reconciled by reading the authoritative record", async () => {
  const record = desired();
  const lost = port(
    [observation({ state: "absent" }), observation({ state: "present", proposal: record })],
    () => ({ status: "lost" }),
  );

  const result = await reconcileProposalLifecycle(draft(record), async () => source, lost.port);

  assert.equal(result.status, "proposed");
  assert.equal(result.action, "existing");
  assert.equal(lost.creates.length, 1);
});

void test("M4 an unresolved lost response is retryable and cannot cause a blind second create", async () => {
  const record = desired();
  const lost = port([observation({ state: "absent" }), observation({ state: "absent" })], () => ({
    status: "lost",
  }));

  const result = await reconcileProposalLifecycle(draft(record), async () => source, lost.port);

  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "PROPOSAL_WRITE_UNVERIFIED");
  assert.equal(result.blockers[0]?.retryable, true);
  assert.equal(lost.creates.length, 1);
});

void test("M4 edited, foreign, closed and stale observations fail closed", async () => {
  const record = desired();
  const edited = { ...record, tree: "e".repeat(40) };
  const cases: readonly {
    readonly observation: ProposalObservation;
    readonly currentSource: string | null;
    readonly code: string;
  }[] = [
    {
      observation: { state: "present", proposal: edited },
      currentSource: source,
      code: "PROPOSAL_CONFLICT",
    },
    {
      observation: { state: "present", proposal: { ...record, state: "closed" } },
      currentSource: source,
      code: "PROPOSAL_RETIREMENT_REQUIRED",
    },
    {
      observation: { state: "absent" },
      currentSource: "f".repeat(40),
      code: "STALE_PROPOSAL",
    },
    {
      observation: { state: "unknown" },
      currentSource: source,
      code: "PROPOSAL_UNKNOWN",
    },
  ];

  for (const item of cases) {
    const candidate = port([item.observation], () => ({ status: "created", proposal: record }));
    const result = await reconcileProposalLifecycle(
      draft(record),
      async () => item.currentSource,
      candidate.port,
    );
    assert.equal(result.status, "blocked", item.code);
    assert.equal(result.blockers[0]?.code, item.code);
    assert.equal(candidate.creates.length, 0);
  }
});

void test("M4 disabled or unproven write capabilities never request a mutation", async () => {
  const record = desired();
  const disabled = port(
    [observation({ state: "absent" })],
    () => ({ status: "created", proposal: record }),
    {
      ...qualified,
      atomicCreate: false,
    },
  );

  const result = await reconcileProposalLifecycle(draft(record), async () => source, disabled.port);

  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "PROPOSAL_WRITE_UNSUPPORTED");
  assert.equal(disabled.creates.length, 0);
});

void test("M4 main movement immediately before creation blocks the write", async () => {
  const record = desired();
  const candidate = port([observation({ state: "absent" })], () => ({
    status: "created",
    proposal: record,
  }));
  const sources = [source, "f".repeat(40)];
  let index = 0;

  const result = await reconcileProposalLifecycle(
    draft(record),
    async () => sources[index++] ?? null,
    candidate.port,
  );

  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "STALE_PROPOSAL");
  assert.equal(candidate.creates.length, 0);
});

void test("M4 concurrent owners produce one transition and the other fails closed", async () => {
  const record = desired();
  let creates = 0;
  const observations: readonly ProposalObservation[] = [
    { state: "absent" },
    { state: "absent" },
    { state: "present", proposal: record },
  ];
  let observationsIndex = 0;
  const candidate: ProposalLifecyclePort = {
    capabilities: qualified,
    readProtectedHead: async () => source,
    observePublication: async () => ({ pending: false }),
    observe: async () =>
      observations[Math.min(observationsIndex++, observations.length - 1)] ??
      observation({ state: "unknown" }),
    create: async () => {
      creates++;
      if (creates === 1) return { status: "created", proposal: record };
      return { status: "conflict", proposal: { ...record, tree: "e".repeat(40) } };
    },
  };

  const results = await Promise.all([
    reconcileProposalLifecycle(draft(record), async () => source, candidate),
    reconcileProposalLifecycle(draft(record), async () => source, candidate),
  ]);

  assert.equal(results.filter((result) => result.status === "proposed").length, 1);
  assert.equal(results.filter((result) => result.status === "blocked").length, 1);
  assert.equal(creates, 2);
});

void test("M4 denied and unverified writes have distinct retry behavior", async () => {
  const record = desired();
  const denied = port([observation({ state: "absent" })], () => ({
    status: "denied",
    detail: "permission denied",
  }));
  const deniedResult = await reconcileProposalLifecycle(
    draft(record),
    async () => source,
    denied.port,
  );
  assert.equal(deniedResult.status, "blocked");
  assert.equal(deniedResult.blockers[0]?.code, "PROPOSAL_WRITE_DENIED");
  assert.equal(deniedResult.blockers[0]?.retryable, false);

  const unverified = port(
    [observation({ state: "absent" }), observation({ state: "absent" })],
    () => ({ status: "created", proposal: record }),
  );
  const unverifiedResult = await reconcileProposalLifecycle(
    draft(record),
    async () => source,
    unverified.port,
  );
  assert.equal(unverifiedResult.status, "blocked");
  assert.equal(unverifiedResult.blockers[0]?.code, "PROPOSAL_WRITE_FAILED");
});

void test("M4 thrown and unknown post-write observations never trigger another mutation", async () => {
  const record = desired();
  const thrown = port(
    [observation({ state: "absent" }), observation({ state: "present", proposal: record })],
    () => {
      throw new Error("lost response");
    },
  );
  const thrownResult = await reconcileProposalLifecycle(
    draft(record),
    async () => source,
    thrown.port,
  );
  assert.equal(thrownResult.status, "proposed");
  assert.equal(thrown.creates.length, 1);

  const unknown = port(
    [observation({ state: "absent" }), observation({ state: "unknown", detail: "timeout" })],
    () => ({ status: "created", proposal: record }),
  );
  const unknownResult = await reconcileProposalLifecycle(
    draft(record),
    async () => source,
    unknown.port,
  );
  assert.equal(unknownResult.status, "blocked");
  assert.equal(unknownResult.blockers[0]?.code, "PROPOSAL_UNKNOWN");
  assert.equal(unknown.creates.length, 1);
});

void test("M4 a post-write source change reports the existing proposal as stale", async () => {
  const record = desired();
  const candidate = port(
    [observation({ state: "absent" }), observation({ state: "present", proposal: record })],
    () => ({ status: "created", proposal: record }),
  );
  const sources = [source, source, "f".repeat(40)];
  let index = 0;
  const result = await reconcileProposalLifecycle(
    draft(record),
    async () => sources[index++] ?? null,
    candidate.port,
  );

  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "STALE_PROPOSAL");
  assert.equal(result.blockers[0]?.details?.proposal?.id, record.id);
});

void test("M5 missing publication visibility cannot grant another version", async () => {
  const candidate = port([{ state: "absent" }], () => ({ status: "lost" }));
  const result = await reconcileProposalLifecycle(draft(desired()), async () => source, {
    capabilities: qualified,
    readProtectedHead: async () => source,
    observe: (request) => candidate.port.observe(request),
    create: (request) => candidate.port.create(request),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "PROPOSAL_UNKNOWN");
  assert.equal(candidate.creates.length, 0);
});

void test("M5 a merged release awaiting completion blocks a competing proposal", async () => {
  const record = desired();
  const candidate = port([observation({ state: "absent" })], () => ({
    status: "created",
    proposal: record,
  }));
  const pendingPort = {
    ...candidate.port,
    observePublication: async () => ({ pending: true, detail: "tag is missing" }),
  };

  const result = await reconcileProposalLifecycle(draft(record), async () => source, pendingPort);

  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "PUBLICATION_PENDING");
  assert.equal(candidate.creates.length, 0);
});

void test("M4 Source lifecycle adapter exposes only explicit fail-closed outcomes", async () => {
  const adapter = createSourceProposalLifecyclePort();
  const record = desired();

  assert.equal(adapter.capabilities.createDraft, false);
  assert.equal(await adapter.readProtectedHead(repository), null);
  assert.deepEqual(await adapter.observe({ repository, stream: "release/next" }), {
    state: "unknown",
    detail: "Hosted proposal writes are not qualified.",
  });
  assert.deepEqual(
    await adapter.create({ ...draft(record), idempotencyKey: proposalIdempotencyKey(record) }),
    { status: "denied", detail: "Hosted proposal writes are not qualified." },
  );
});

void test("M7 proposal identity binds the selected provider", () => {
  const githubManifest = { ...manifest(), provider: "github" as const };
  const githubPlan = { ...plan(), provider: "github" as const };
  assert.doesNotThrow(() => makeImmutableProposal(githubManifest, githubPlan, configDigest));
  assert.throws(() => makeImmutableProposal(githubManifest, plan(), configDigest), /disagree/u);
});

void test("M4 invalid manifest bindings and inconsistent reads fail closed", () => {
  assert.throws(
    () =>
      makeImmutableProposal(
        { ...manifest(), plan: { ...manifest().plan, baseline: null } },
        plan(),
        configDigest,
      ),
    /baseline/u,
  );
  assert.throws(
    () => makeImmutableProposal({ ...manifest(), source: baseline }, plan(), configDigest),
    /disagree/u,
  );
  assert.throws(
    () => makeImmutableProposal({ ...manifest(), head: "abbreviated" }, plan(), configDigest),
    /invalid object identity/u,
  );
  const configDigestValue = releaseConfigDigest({
    autoCorrectPrTitle: true,
    publishImage: false,
  });
  assert.match(configDigestValue, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(
    configDigestValue,
    releaseConfigDigest({ autoCorrectPrTitle: true, publishImage: false }),
  );

  const decision = reconcileProposalObservation(desired(), { state: "absent" }, source, {
    ...qualified,
    consistentReads: false,
  });
  assert.equal(decision.action, "blocked");
  assert.equal(decision.blocker.code, "PROPOSAL_UNKNOWN");
});

void test("M4 every immutable identity mismatch and write capability is rejected", () => {
  const invalidManifests: readonly ProposalManifest[] = [
    { ...manifest(), repository: "other/widget" },
    { ...manifest(), producer: baseline },
    { ...manifest(), plan: { ...manifest().plan, digest: `sha256:${"0".repeat(64)}` } },
    { ...manifest(), plan: { ...manifest().plan, version: "1.2.4" } },
    { ...manifest(), tree: { ...manifest().tree, oid: "abbreviated" } },
    { ...manifest(), objectFormat: "sha256" },
  ];
  for (const invalid of invalidManifests)
    assert.throws(() => makeImmutableProposal(invalid, plan(), configDigest));
  assert.throws(
    () => makeImmutableProposal(manifest(), { ...plan(), title: "chore: wrong" }, configDigest),
    /disagree/u,
  );

  for (const capability of ["createDraft", "atomicCreate", "immutableRefs"] as const) {
    const decision = reconcileProposalObservation(desired(), { state: "absent" }, source, {
      ...qualified,
      [capability]: false,
    });
    assert.equal(decision.action, "blocked");
    assert.equal(decision.blocker.code, "PROPOSAL_WRITE_UNSUPPORTED");
  }
  const unavailable = reconcileProposalObservation(
    desired(),
    { state: "present", proposal: desired() },
    null,
    qualified,
  );
  assert.equal(unavailable.action, "blocked");
  assert.equal(unavailable.blocker.code, "STALE_PROPOSAL");
});

void test("M4 pure observation reconciliation distinguishes exact content from state changes", () => {
  const record = desired();
  const ready = { ...record, state: "ready" as const };
  const decision = reconcileProposalObservation(
    record,
    { state: "present", proposal: ready },
    source,
    qualified,
  );

  assert.equal(decision.action, "noop");
  assert.equal(
    reconcileProposalObservation(
      record,
      { state: "present", proposal: { ...record, state: "merged" } },
      source,
      qualified,
    ).action,
    "blocked",
  );
});

void test("M4 a substituted baseline, date or Git format cannot inherit the plan digest", () => {
  const original = manifest();
  assert.ok(original.plan.baseline);
  const other = { ...original.plan.baseline, commitSha: head };
  for (const changed of [
    { ...original, plan: { ...original.plan, baseline: other } },
    { ...original, date: "2027-01-01" },
    {
      ...original,
      objectFormat: "sha256" as const,
      head: "c".repeat(64),
      tree: { ...original.tree, oid: "d".repeat(64) },
    },
  ])
    assert.throws(() => makeImmutableProposal(changed, plan(), configDigest), /disagree/u);
});

void test("M4 unqualified reads cannot confirm even a matching ready proposal", () => {
  const result = reconcileProposalObservation(
    desired(),
    { state: "present", proposal: desired() },
    source,
    { ...qualified, consistentReads: false },
  );
  assert.equal(result.action, "blocked");
  assert.equal(result.blocker.code, "PROPOSAL_UNKNOWN");
});

void test("M4-08 missing or withdrawn protected authority cannot create or reuse a draft", async () => {
  const record = desired();
  for (const state of [{ state: "absent" }, { state: "present", proposal: record }] as const) {
    for (const authority of [
      async () => null,
      async () => {
        throw new Error("unavailable");
      },
    ]) {
      const candidate = port([state], () => ({ status: "lost" }));
      const result = await reconcileProposalLifecycle(draft(record), async () => source, {
        ...candidate.port,
        readProtectedHead: authority,
      });
      assert.equal(result.status, "blocked");
      assert.equal(result.blockers[0]?.code, "PROPOSAL_UNKNOWN");
      assert.equal(candidate.creates.length, 0);
    }
  }
});

void test("M4-04 native main advances during a lost create while the checkout stands still", async () => {
  const record = desired();
  const candidate = port([{ state: "absent" }, { state: "present", proposal: record }], () => ({
    status: "lost",
  }));
  const result = await reconcileProposalLifecycle(draft(record), async () => source, {
    ...candidate.port,
    readProtectedHead: async () => (candidate.creates.length === 0 ? source : "f".repeat(40)),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "STALE_PROPOSAL");
  assert.equal(result.blockers[0]?.details?.proposal?.id, record.id);
  assert.equal(candidate.creates.length, 1);
});

void test("M4-03 publication beginning before create or during readback prevents success", async () => {
  const record = desired();
  for (const transition of [2, 3]) {
    const candidate = port([{ state: "absent" }, { state: "present", proposal: record }], () => ({
      status: "created",
      proposal: record,
    }));
    let reads = 0;
    const result = await reconcileProposalLifecycle(draft(record), async () => source, {
      ...candidate.port,
      observePublication: async () => ({ pending: ++reads === transition }),
    });
    assert.equal(result.status, "blocked");
    assert.equal(result.blockers[0]?.code, "PUBLICATION_PENDING");
    assert.equal(candidate.creates.length, transition === 2 ? 0 : 1);
    if (transition === 3) assert.equal(result.blockers[0]?.details?.proposal?.id, record.id);
  }
});

void test("M4-08 losing immutable refs during authorization must stop the mutation", async () => {
  const record = desired();
  const candidate = port([{ state: "absent" }], () => ({ status: "lost" }));
  const capabilities = { ...qualified };
  let reads = 0;
  const result = await reconcileProposalLifecycle(draft(record), async () => source, {
    ...candidate.port,
    capabilities,
    readProtectedHead: async () => {
      if (++reads === 2) capabilities.immutableRefs = false;
      return source;
    },
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "PROPOSAL_WRITE_UNSUPPORTED");
  assert.equal(candidate.creates.length, 0);
});

void test("M4 a contradictory native draft receipt cannot be hidden by a matching later read", async () => {
  const record = desired();
  for (const status of ["created", "existing"] as const) {
    for (const mismatch of [
      { head: source },
      { tree: source },
      { repository: "other/widget" },
      { state: "closed" as const },
    ]) {
      const candidate = port([{ state: "absent" }, { state: "present", proposal: record }], () => ({
        status,
        proposal: { ...record, ...mismatch },
      }));
      const result = await reconcileProposalLifecycle(
        draft(record),
        async () => source,
        candidate.port,
      );
      assert.equal(result.status, "blocked");
      assert.equal(result.blockers[0]?.code, "PROPOSAL_CONFLICT");
      assert.equal(candidate.creates.length, 1);
    }
  }
});
