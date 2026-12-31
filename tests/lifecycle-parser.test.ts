import assert from "node:assert/strict";
import test from "node:test";

import { parseImmutableProposal } from "../src/domain/proposal/lifecycle-parser.ts";
import type { ImmutableProposalRecord } from "../src/domain/proposal/lifecycle.ts";

const baseline = "a".repeat(40);
const source = "b".repeat(40);
const head = "c".repeat(40);
const tree = "d".repeat(40);

function validProposal(): ImmutableProposalRecord {
  return {
    schema: 1,
    id: `sha256:${"1".repeat(64)}`,
    repository: "acme/widget",
    stream: "release/next",
    baseline: {
      kind: "stable-tag",
      reference: "v1.2.3",
      commitSha: baseline,
      version: "1.2.3",
    },
    source,
    producer: source,
    configDigest: `sha256:${"2".repeat(64)}`,
    planDigest: `sha256:${"3".repeat(64)}`,
    version: "1.3.0",
    head,
    tree,
    objectFormat: "sha1",
    state: "open",
    title: "chore(release): v1.3.0",
    body: "[v1.3.0] - [2026-12-30]\n---\n## Summary\nDeterministic.\n",
    files: [
      {
        path: "package.json",
        mode: "regular",
        inputOid: baseline,
        inputSha256: "4".repeat(64),
        outputOid: head,
        outputSha256: "5".repeat(64),
        lineEndings: { input: "lf", output: "lf" },
      },
    ],
    inputs: [{ path: "package.json", oid: baseline, sha256: "4".repeat(64) }],
    treeEntries: [{ path: "package.json", mode: "regular", oid: head }],
    manifestDigest: `sha256:${"6".repeat(64)}`,
  };
}

void test("parseImmutableProposal preserves a complete valid record", () => {
  const input = validProposal();
  const before = structuredClone(input);

  const result = parseImmutableProposal(input);

  assert.deepEqual(result, input);
  assert.deepEqual(input, before);
});

void test("parseImmutableProposal accepts empty collections", () => {
  const input = { ...validProposal(), files: [], inputs: [], treeEntries: [] };

  assert.deepEqual(parseImmutableProposal(input), input);
});

function withProposal(overrides: Record<string, unknown>): unknown {
  const input = validProposal();
  return { ...input, ...overrides };
}

void test("parseImmutableProposal rejects every malformed identity and collection variant", () => {
  const file = validProposal().files[0];
  assert.ok(file !== undefined);
  const cases: readonly unknown[] = [
    withProposal({ id: "bad" }),
    withProposal({ repository: "bad repo" }),
    withProposal({ baseline: null }),
    withProposal({ baseline: { ...validProposal().baseline, kind: "invalid" } }),
    withProposal({ baseline: { ...validProposal().baseline, reference: "bad\nref" } }),
    withProposal({ baseline: { ...validProposal().baseline, commitSha: "bad" } }),
    withProposal({ baseline: { ...validProposal().baseline, version: null } }),
    withProposal({ source: "bad" }),
    withProposal({ producer: "bad" }),
    withProposal({ configDigest: "bad" }),
    withProposal({ planDigest: "bad" }),
    withProposal({ version: "1.3" }),
    withProposal({ head: "bad" }),
    withProposal({ tree: "bad" }),
    withProposal({ objectFormat: "invalid" }),
    withProposal({ state: "unknown" }),
    withProposal({ title: "chore: wrong" }),
    withProposal({ body: "bad\u0001body" }),
    withProposal({ manifestDigest: "bad" }),
    withProposal({ files: "bad" }),
    withProposal({ inputs: "bad" }),
    withProposal({ treeEntries: "bad" }),
    withProposal({ files: [{ ...file, inputOid: "bad" }] }),
    withProposal({ files: [{ ...file, inputSha256: "bad" }] }),
    withProposal({ files: [{ ...file, outputOid: "bad" }] }),
    withProposal({ files: [{ ...file, outputSha256: "bad" }] }),
    withProposal({ files: [{ ...file, mode: "invalid" }] }),
    withProposal({ files: [{ ...file, path: "../package.json" }] }),
    withProposal({
      files: [{ ...file, lineEndings: { input: "invalid", output: "lf" } }],
    }),
    withProposal({
      files: [{ ...file, lineEndings: { input: "lf", output: "invalid" } }],
    }),
    withProposal({ inputs: [{ path: "../package.json", oid: baseline, sha256: "4".repeat(64) }] }),
    withProposal({ inputs: [{ path: "package.json", oid: "bad", sha256: "4".repeat(64) }] }),
    withProposal({ inputs: [{ path: "package.json", oid: baseline, sha256: "bad" }] }),
    withProposal({ treeEntries: [{ path: "../bad", mode: "regular", oid: head }] }),
    withProposal({ treeEntries: [{ path: "package.json", mode: "invalid", oid: head }] }),
    withProposal({ treeEntries: [{ path: "package.json", mode: "regular", oid: "bad" }] }),
  ];

  for (const input of cases) assert.equal(parseImmutableProposal(input), null);
});

void test("parseImmutableProposal accepts start-SHA, new-file, executable and multiline controls", () => {
  const file = validProposal().files[0];
  const entry = validProposal().treeEntries[0];
  assert.ok(file !== undefined && entry !== undefined);
  const input = {
    ...validProposal(),
    baseline: {
      kind: "start-sha" as const,
      reference: "reviewed-start",
      commitSha: baseline,
      version: null,
    },
    body: "first\u2028second",
    files: [{ ...file, inputOid: null, inputSha256: null, mode: "executable" as const }],
    treeEntries: [{ ...entry, mode: "executable" as const }],
  };

  assert.deepEqual(parseImmutableProposal(input), input);
  assert.equal(
    parseImmutableProposal({
      ...input,
      baseline: { ...input.baseline, version: "1.2.3" },
    }),
    null,
  );
});

void test("parseImmutableProposal rejects malformed scalar identity and nested records", () => {
  const cases: readonly unknown[] = [
    { ...validProposal(), schema: 2 },
    { ...validProposal(), head: "abbreviated" },
    { ...validProposal(), objectFormat: "sha256" },
    { ...validProposal(), title: "chore: wrong" },
    { ...validProposal(), state: "unknown" },
    { ...validProposal(), files: "not-an-array" },
    {
      ...validProposal(),
      files: [{ ...validProposal().files[0], outputOid: "abbreviated" }],
    },
    {
      ...validProposal(),
      inputs: [{ path: "../package.json", oid: baseline, sha256: "4".repeat(64) }],
    },
    {
      ...validProposal(),
      treeEntries: [{ path: "package.json", mode: "invalid", oid: head }],
    },
  ];

  for (const input of cases) assert.equal(parseImmutableProposal(input), null);
});
