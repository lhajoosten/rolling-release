import assert from "node:assert/strict";
import test from "node:test";

import {
  parseLegacyLandingMapping,
  parseLegacyMappings,
  parseLegacyObservation,
  parseLegacyReview,
} from "../src/domain/migration/validation.ts";

const repository = "acme/widget";
const baseline = "a".repeat(40);
const source = "b".repeat(40);
const head = "c".repeat(40);
const landing = "d".repeat(40);
const tree = "e".repeat(40);

function commit(sha: string, parents: readonly string[] = [baseline]) {
  return {
    sha,
    tree,
    parents,
    subject: "feat(export): add CSV export",
    authorName: "Fixture",
    authorEmail: "fixture@example.invalid",
  };
}

function review() {
  return {
    schema: 1,
    provider: "source",
    producer: source,
    repository,
    branch: "main",
    baseline,
    source,
    previousVersion: "1.2.3",
    changes: [
      { number: 41, title: "feat(export): add CSV export", author: "alice", requiredAction: null },
    ],
    version: "1.3.0",
    files: [{ path: "CHANGELOG.md", sha256: `sha256:${"1".repeat(64)}` }],
  };
}

function mapping() {
  return {
    schema: 1,
    repository,
    pullRequest: 41,
    target: "main",
    baseline: false,
    base: { ...commit(baseline, []), subject: "chore: baseline" },
    head: commit(head),
    landing: { ...commit(landing), subject: "chore(release): v1.3.0" },
    originals: [commit(head)],
  };
}

void test("M8 valid V1 review and landing map retain exact identities", () => {
  const parsedReview = parseLegacyReview(review());
  assert.notEqual(parsedReview, null);
  if (parsedReview !== null) {
    assert.equal(parsedReview.provider, "source");
    assert.equal(parsedReview.previousVersion, "1.2.3");
    assert.equal(parsedReview.changes[0]?.number, 41);
  }
  const parsedMapping = parseLegacyLandingMapping(mapping());
  assert.notEqual(parsedMapping, null);
  if (parsedMapping !== null) {
    assert.equal(parsedMapping.pullRequest, 41);
    assert.equal(parsedMapping.originals[0]?.sha, head);
    assert.equal(parsedMapping.landing.parents[0], baseline);
  }
  assert.deepEqual(parseLegacyMappings([mapping()]), [parsedMapping]);
});

void test("M8 malformed legacy reviews fail closed", () => {
  for (const value of [
    { ...review(), extra: true },
    { ...review(), provider: "ado" },
    { ...review(), branch: "trunk" },
    { ...review(), baseline: "abc" },
    { ...review(), source: "f".repeat(64) },
    { ...review(), previousVersion: "1.2" },
    { ...review(), previousVersion: false },
    { ...review(), version: "latest" },
    { ...review(), files: [{ path: "../CHANGELOG.md", sha256: `sha256:${"1".repeat(64)}` }] },
    { ...review(), files: [{ path: "CHANGELOG.md", sha256: "not-a-digest" }] },
    {
      ...review(),
      changes: [
        { number: 41, title: "one", author: null, requiredAction: null },
        { number: 41, title: "two", author: null, requiredAction: null },
      ],
    },
  ])
    assert.equal(parseLegacyReview(value), null);
});

void test("M8 malformed landing maps and observations fail closed", () => {
  for (const value of [
    { ...mapping(), target: "topic" },
    { ...mapping(), baseline: "yes" },
    { ...mapping(), originals: [] },
    { ...mapping(), head: { ...commit(head), parents: [baseline, baseline] } },
    { ...mapping(), landing: { ...commit(landing), sha: "abc" } },
    { ...mapping(), base: { ...commit(baseline, []), tree: "f".repeat(64) } },
  ])
    assert.equal(parseLegacyLandingMapping(value), null);
  assert.equal(parseLegacyMappings({}), null);
  assert.equal(parseLegacyObservation({ state: "merged" })?.state, "merged");
  assert.equal(parseLegacyObservation({ state: "unknown" }), null);
  assert.equal(parseLegacyObservation({ state: "merged", head: "abc" }), null);
  assert.equal(parseLegacyObservation({ state: "merged", published: "yes" }), null);
  assert.equal(parseLegacyObservation({ state: "merged", extra: true }), null);
});

void test("M8 reads schema-1 raw V1 digests and rejects duplicate file identities", () => {
  const file = {
    path: "CHANGELOG.md",
    sha256: "2fb9930a5bc0c35621d213a83ba6f59db841fa358bb0eb12d82d7e84a732ce75",
  };
  assert.equal(
    parseLegacyReview({ ...review(), files: [file] })?.files[0]?.sha256,
    `sha256:${file.sha256}`,
  );
  assert.equal(
    parseLegacyReview({ ...review(), files: [...review().files, ...review().files] }),
    null,
  );
});

void test("M8 duplicate originals or omission of the reviewed head cannot satisfy footprint counts", () => {
  for (const originals of [[commit(head), commit(head)], [commit(landing)]]) {
    assert.equal(parseLegacyLandingMapping({ ...mapping(), originals }), null);
  }
});

void test("M8 boundary decoders reject truncated evidence and mixed Git identity formats", () => {
  const change = review().changes[0];
  for (const fields of [
    { repository: "invalid" },
    { producer: "b".repeat(64) },
    { source: "bad" },
    { version: "bad" },
    { changes: null },
    { files: {} },
    { files: [null] },
    { changes: [null] },
    ...[{ author: "" }, { number: -1 }, { title: 1 }, { requiredAction: 123 }].map((part) => ({
      changes: [{ ...change, ...part }],
    })),
  ])
    assert.equal(parseLegacyReview({ ...review(), ...fields }), null);
  for (const fields of [
    { pullRequest: 0 },
    { repository: "invalid" },
    { target: null },
    { landing: null },
    { originals: [null] },
    { originals: null },
    ...[
      { authorName: null },
      { authorEmail: null },
      { tree: null },
      { parents: null },
      { subject: 1 },
      { parents: ["abc"] },
      { parents: ["a".repeat(64)] },
      { sha: "a".repeat(64), tree: "b".repeat(64), parents: [] },
    ].map((part) => ({ head: { ...commit(head), ...part } })),
  ])
    assert.equal(parseLegacyMappings([{ ...mapping(), ...fields }]), null);
  assert.equal(parseLegacyObservation(null), null);
  assert.equal(parseLegacyObservation({ state: "merged", landing: "abbrev" }), null);
  assert.equal(parseLegacyObservation({ state: "approved", head })?.head, head);
  assert.equal(parseLegacyLandingMapping({ ...mapping(), target: "v1.2.3" })?.target, "v1.2.3");
});
