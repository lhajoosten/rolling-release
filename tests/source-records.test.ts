import assert from "node:assert/strict";
import test from "node:test";

import { ForgeCursorError } from "../src/domain/forge/cursor.ts";
import {
  cursor,
  parseCommitFields,
  parsePullMetadata,
  parseRelease,
  parseRepository,
  pullState,
  SourceRecordError,
} from "../src/adapters/source/records.ts";

const repository = "acme/widget";
const base = "a".repeat(40);
const head = "b".repeat(40);
const tree = "c".repeat(40);

const metadata = {
  id: "repo-id",
  owner: "acme",
  name: "widget",
  visibility: "public",
  objectFormat: "sha1",
  defaultBranch: "main",
  archived: false,
  viewerCanAdminister: true,
  branches: ["main"],
};
const commit = {
  sha: head,
  tree,
  parents: [base],
  title: "feat(export): add CSV export",
  author: { name: "Alice", email: "alice@example.invalid" },
};
const pull = {
  number: 41,
  state: "merged",
  draft: false,
  author: "alice",
  title: "custom title",
  body: "",
  base: "main",
  baseSha: base,
  head: "feature",
  headRepo: repository,
  headSha: head,
  mergeCommitSha: "d".repeat(40),
};
const release = {
  id: "release-id",
  tag: "v1.0.0",
  name: "v1.0.0",
  body: "notes",
  targetOid: base,
  draft: false,
  prerelease: false,
};

function invalid(value: unknown, parse: (value: unknown) => unknown): void {
  assert.throws(() => parse(value), SourceRecordError);
}

void test("[RR-018] Given malformed repository, commit, PR and release scalars, When parsed, Then invalid records are rejected", () => {
  const invalidRepositories: unknown[] = [
    { ...metadata, objectFormat: "sha512" },
    { ...metadata, branches: "main" },
    { ...metadata, id: "" },
    { ...metadata, owner: " acme" },
    { ...metadata, archived: "yes" },
    { ...metadata, viewerCanAdminister: 1 },
    { ...metadata, branches: [""] },
  ];
  for (const value of invalidRepositories) invalid(value, parseRepository);

  const invalidCommits: unknown[] = [
    { ...commit, sha: "abc" },
    { ...commit, tree: "abc" },
    { ...commit, parents: "base" },
    { ...commit, parents: [base, base] },
    { ...commit, parents: ["abc"] },
    { ...commit, title: "" },
    { ...commit, title: " title" },
    { ...commit, title: undefined, message: "" },
    { ...commit, title: undefined, message: undefined },
    { ...commit, author: null },
    { ...commit, author: { name: "", email: "alice@example.invalid" } },
    { ...commit, repository: "other/widget" },
  ];
  for (const value of invalidCommits) invalid(value, (item) => parseCommitFields(item, repository));

  const invalidPulls: unknown[] = [
    { ...pull, number: 0 },
    { ...pull, state: "invalid" },
    { ...pull, draft: "no" },
    { ...pull, author: "" },
    { ...pull, title: "" },
    { ...pull, body: null },
    { ...pull, base: "" },
    { ...pull, baseSha: "abc" },
    { ...pull, headRepo: "invalid" },
    { ...pull, headSha: "abc" },
    { ...pull, mergeCommitSha: "abc" },
  ];
  for (const value of invalidPulls) invalid(value, parsePullMetadata);

  const invalidReleases: unknown[] = [
    { ...release, id: "" },
    { ...release, tag: "v1.0.0", name: "different" },
    { ...release, body: null },
    { ...release, targetOid: "abc" },
    { ...release, draft: "no" },
    { ...release, prerelease: 1 },
  ];
  for (const value of invalidReleases) invalid(value, parseRelease);
});

void test("[RR-016] Given invalid states and cursors, When validated, Then unsafe values are rejected", () => {
  assert.throws(() => pullState("invalid", "state"), SourceRecordError);
  for (const value of ["", "bad cursor", "bad?cursor", "x".repeat(513), 1])
    assert.throws(() => cursor(value, "cursor"), ForgeCursorError);
  assert.equal(cursor(null, "cursor"), null);
});
