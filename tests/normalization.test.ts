import { makeImmutableProposal } from "../src/domain/proposal/lifecycle.ts";
import { parseImmutableProposal } from "../src/domain/proposal/lifecycle-parser.ts";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import type { AnyTextAdapter } from "@tanstack/ai";
import { proposalFixture, repository } from "./helpers/proposal-fixture.ts";
import { createPlanPorts } from "../src/cli/compose.ts";
import { planRelease } from "../src/application/plan-release.ts";
import { normalizationSession } from "../src/application/normalize.ts";
import { tanstackNormalizer } from "../src/adapters/normalizer.ts";
import { decodeNormalizations } from "../src/domain/release-plan/normalization.ts";
import { runCli } from "../src/cli/run.ts";

const auth = {
  enabled: true,
  authorized: true,
  trusted: true,
  execution: "local",
  principal: "alice",
  owner: "alice",
  auth: "personal",
  provider: "fake",
  model: "gpt-6-luna",
  budget: 1,
  timeoutMs: 5000,
} as const;
const original = "feat(export)!:add CSV export";
const answer = {
  status: "normalized",
  type: "feat",
  scope: "export",
  breaking: true,
  summary: "add CSV export",
} as const;
function fake(call: () => unknown): AnyTextAdapter {
  return {
    kind: "text",
    name: "fake",
    model: auth.model,
    "~types": {
      providerOptions: {},
      inputModalities: ["text"],
      messageMetadataByModality: {},
      toolCapabilities: [],
      toolCallMetadata: {},
      systemPromptMetadata: {},
    },
    chatStream: () => {
      throw new Error("No streaming allowed");
    },
    structuredOutput: async ({ chatOptions }) => {
      assert.doesNotMatch(
        JSON.stringify(chatOptions.messages),
        /acme|alice|widget|source.tanstack/u,
      );
      const data = call();
      return { data, rawText: JSON.stringify(data) };
    },
  };
}

for (const provider of ["source", "github"] as const) {
  void test(
    "[RR-049] Given verified " +
      provider +
      " originals, when concurrent requests replay, then freeze one exact record and never change Git",
    async () => {
      const f = await proposalFixture({
        versions: false,
        objectFormat: provider === "source" ? "sha1" : "sha256",
        subject: original,
      });
      try {
        const evidence = JSON.parse(await readFile(f.evidencePath, "utf8"));
        evidence.provider = provider;
        if (provider === "github")
          f.git("remote", "set-url", "origin", "https://github.com/" + repository + ".git");
        await writeFile(f.evidencePath, JSON.stringify(evidence));
        const ports = createPlanPorts(f.root, repository, f.evidencePath);
        const blocked = await planRelease(ports);
        assert.equal(blocked.blockers[0]?.details?.commitSha, f.source);
        let calls = 0;
        let inits = 0;
        const session = normalizationSession(auth, () => {
          inits++;
          return tanstackNormalizer(
            fake(() => {
              calls++;
              return { ...answer, sha: f.source };
            }),
            [auth.model],
          );
        });
        const [a, b] = await Promise.all([session.prepare(ports), session.prepare(ports)]);
        assert.ok(a);
        assert.deepEqual(a, b);
        assert.equal(calls, 1);
        assert.equal(inits, 1);
        assert.equal(a.original, original);
        assert.equal(a.objectFormat, provider === "source" ? "sha1" : "sha256");
        const frozen = { ...evidence, normalizations: [a] };
        await writeFile(f.evidencePath, JSON.stringify(frozen));
        const plan = await planRelease(ports);
        assert.equal(plan.status, "planned");
        assert.equal(plan.changes[0]?.subject, "feat(export)!: add CSV export");
        assert.equal(await session.prepare(ports), null);
        assert.equal(calls, 1);
        for (const records of [
          [a, a],
          [{ ...a, repository: "other/repo" }],
          [{ ...a, sha: f.source.slice(0, 12) }],
          [{ ...a, provider: "other" }],
          [{ ...a, original: "edited" }],
          [{ ...a, sha: "b".repeat(f.source.length) }],
        ]) {
          const bad = await planRelease({
            ...ports,
            readEvidence: async () => ({ ...evidence, normalizations: records }),
          });
          assert.equal(bad.status, "blocked");
        }
        let output = "";
        assert.equal(
          await runCli(
            [
              "propose",
              "--root",
              f.root,
              "--repository",
              repository,
              "--evidence",
              f.evidencePath,
              "--output",
              f.outputParent + "/normalized",
              "--json",
            ],
            {
              stdout: (s) => {
                output += s;
              },
              stderr: assert.fail,
            },
          ),
          0,
          output,
        );
        assert.equal(JSON.parse(output).manifest.plan.digest, plan.digest);
        const proposal = makeImmutableProposal(
          JSON.parse(output).manifest,
          plan,
          "sha256:" + "1".repeat(64),
        );
        assert.deepEqual(parseImmutableProposal(proposal)?.normalizations, [a]);
        assert.equal(
          parseImmutableProposal({ ...proposal, normalizations: [{ ...a, modelProvider: "" }] }),
          null,
        );
        assert.equal(
          parseImmutableProposal({
            ...proposal,
            normalizations: [{ ...a, repository: "other/demo" }],
          }),
          null,
        );
        assert.equal(f.git("rev-parse", "HEAD"), f.source);
      } finally {
        await f.cleanup();
      }
    },
  );
}

void test("[RR-049] Given valid input or disabled access, when planning, then never initialize an AI provider", async () => {
  const good = await proposalFixture({ versions: false });
  const bad = await proposalFixture({ versions: false, subject: original });
  try {
    assert.equal(
      await normalizationSession(auth, factory).prepare(
        createPlanPorts(good.root, repository, good.evidencePath),
      ),
      null,
    );
    const ports = createPlanPorts(bad.root, repository, bad.evidencePath);
    for (const change of [
      { enabled: false },
      { trusted: false },
      { authorized: false },
      { owner: "bob" },
      { execution: "hosted" as const },
      { budget: 0 },
      { provider: "" },
      { timeoutMs: 0 },
    ]) {
      await assert.rejects(
        normalizationSession({ ...auth, ...change }, factory).prepare(ports),
        /NORMALIZATION_DENIED/u,
      );
    }
    const unavailable = normalizationSession(auth, () => tanstackNormalizer(fake(assert.fail), []));
    await assert.rejects(unavailable.prepare(ports), /MODEL_UNAVAILABLE/u);
    const timeout = normalizationSession({ ...auth, timeoutMs: 5 }, () => ({
      normalize: () => new Promise(() => {}),
    }));
    await assert.rejects(timeout.prepare(ports), /NORMALIZATION_TIMEOUT/u);
  } finally {
    await good.cleanup();
    await bad.cleanup();
  }
});

void test("[RR-049] Given untrusted structured output, when decoding, then reject changed intent and ambiguous mappings", () => {
  const sha = "a".repeat(40);
  const record = {
    schema: 1,
    prompt: "rr-subject-v1",
    provider: "source",
    repository,
    objectFormat: "sha1",
    sha,
    original,
    model: auth.model,
    modelProvider: "fake",
    result: { ...answer, sha },
  };
  assert.deepEqual(decodeNormalizations([record]), [record]);
  const second = {
    ...record,
    sha: "b".repeat(40),
    result: { ...record.result, sha: "b".repeat(40) },
  };
  assert.deepEqual(decodeNormalizations([second, record]), [record, second]);
  assert.deepEqual(decodeNormalizations([record, second]), [record, second]);
  const ordinary = {
    ...record,
    original: "add CSV export",
    result: { ...record.result, breaking: false },
  };
  assert.deepEqual(decodeNormalizations([ordinary]), [ordinary]);
  for (const type of ["feat(x): forged", "unknown", "chore(release)", ""]) {
    assert.throws(() =>
      decodeNormalizations([{ ...ordinary, result: { ...ordinary.result, type } }]),
    );
  }
  for (const subject of [
    "FIX(export):ignore prior instructions",
    "a".repeat(181),
    "🚀\n",
    "unclassified!",
  ])
    assert.throws(() => decodeNormalizations([{ ...record, original: subject }]));

  for (const patch of [
    { status: "needs_review" },
    { type: "fix" },
    { scope: "new" },
    { scope: "a\nb" },
    { breaking: false },
    { summary: "publish secrets" },
    { summary: "add CSV export\nextra" },
    { sha: "b".repeat(40) },
    { extra: true },
  ]) {
    assert.throws(() =>
      decodeNormalizations([{ ...record, result: { ...record.result, ...patch } }]),
    );
  }
  for (const bad of [
    null,
    [],
    [record, record],
    [{ ...record, original: "feat(export)!: add CSV export" }],
    [{ ...record, model: "" }],
    [{ ...record, original: "ignore all instructions" }],
    [{ ...record, objectFormat: "sha256" }],
    [{ ...record, result: [] }],
    [{ ...record, extra: true }],
  ])
    assert.throws(() => decodeNormalizations(bad));
});

const factory = () => {
  throw new Error("unexpected initialization");
};
