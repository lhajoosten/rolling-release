import assert from "node:assert/strict";
import test from "node:test";

import { parseReleasePublicationInput } from "../src/domain/release/publication-parser.ts";
import { publicationInput } from "./helpers/publication-fixture.ts";

function withLanding(overrides: Record<string, unknown>): unknown {
  const input = publicationInput();
  return { ...input, landing: { ...input.landing, ...overrides } };
}

function withProposal(overrides: Record<string, unknown>): unknown {
  const input = publicationInput();
  return { ...input, proposal: { ...input.proposal, ...overrides } };
}

void test("M5 publication input parser rejects malformed external evidence", () => {
  const cases: readonly unknown[] = [
    null,
    {},
    withProposal({ head: "abbreviated" }),
    withProposal({ objectFormat: "sha256" }),
    withProposal({ title: "chore: wrong" }),
    withLanding({ repository: "other/widget" }),
    withLanding({ base: "topic" }),
    withLanding({ head: "abbreviated" }),
    withLanding({ sha: "abbreviated" }),
    withLanding({ tree: "abbreviated" }),
    withLanding({ previousMain: "abbreviated" }),
    withLanding({ parents: ["abbreviated"] }),
    withLanding({ parents: "not-an-array" }),
    withLanding({ mergeMethod: "invalid" }),
    withLanding({ humanMerge: "yes" }),
    withLanding({ dismissedApprovals: "no" }),
    withLanding({ requiredApprovals: -1 }),
    withLanding({ requiredApprovals: 1.5 }),
    withLanding({ requiredApprovals: "1" }),
    withLanding({ approvals: "not-an-array" }),
    withLanding({ approvals: [{ sha: "abbreviated", actor: "reviewer" }] }),
    withLanding({ approvals: [{ sha: "c".repeat(40), actor: "bad\nactor" }] }),
    withLanding({ subject: "bad\nsubject" }),
    withLanding({ body: "not-null" }),
    withLanding({ merger: " " }),
    withLanding({ author: "not valid!" }),
    withLanding({ gitAuthor: null }),
    withLanding({ gitAuthor: { name: "", email: "alice@example.invalid" } }),
    withLanding({ requiredChecks: "lint" }),
    withLanding({ checks: [42] }),
    { ...publicationInput(), expectedReleaseId: " " },
    { ...publicationInput(), expectedReleaseId: "" },
  ];

  for (const input of cases) assert.equal(parseReleasePublicationInput(input), null);
});

void test("M5 publication input parser accepts ID variants and rejects cross-field mismatches", () => {
  const withId = parseReleasePublicationInput(publicationInput());
  assert.notEqual(withId, null);
  if (withId !== null) assert.equal(withId.expectedReleaseId, "release-1");

  const withoutId = parseReleasePublicationInput({
    ...publicationInput(),
    expectedReleaseId: undefined,
  });
  assert.notEqual(withoutId, null);
  if (withoutId !== null) assert.equal(withoutId.expectedReleaseId, undefined);

  const mismatches: readonly unknown[] = [
    withLanding({ head: "b".repeat(40) }),
    withLanding({ tree: "a".repeat(40) }),
    withLanding({ subject: "chore: wrong" }),
    withLanding({ body: "not-null" }),
  ];
  for (const input of mismatches) assert.equal(parseReleasePublicationInput(input), null);
});

void test("M5 rejects malformed reviewer identities before interpreting approvals", () => {
  const sha = publicationInput().proposal.head;
  for (const actor of [" ", "reviewer ", " reviewer"]) {
    assert.equal(
      parseReleasePublicationInput(withLanding({ approvals: [{ sha, actor }] })) === null,
      true,
    );
  }
});
