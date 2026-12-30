import assert from "node:assert/strict";
import test from "node:test";

import { parseGitCommitObject } from "../src/domain/git/commit-object.ts";

const tree = "f".repeat(64);
const firstParent = "a".repeat(64);
const secondParent = "b".repeat(64);

function commitObject(headers: readonly string[], message = "feat: add export\nBody\n"): string {
  return `${headers.join("\n")}\n\n${message}`;
}

void test("[RR-005] Given a complete captured commit object, When parsed, Then its identity and subject are exact", () => {
  const parsed = parseGitCommitObject(
    commitObject([
      `tree ${tree}`,
      `parent ${firstParent}`,
      "author Alice Example <alice@example.invalid> 1798584517 +0000",
      "committer Alice Example <alice@example.invalid> 1798584518 +0000",
    ]),
  );

  assert.deepEqual(parsed, {
    tree,
    parents: [firstParent],
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
    subject: "feat: add export",
  });
});

void test("[RR-005] Given a root commit object, When parsed, Then it has no parents", () => {
  const parsed = parseGitCommitObject(
    commitObject([
      `tree ${tree}`,
      "author Alice Example <alice@example.invalid> 1798584517 +0000",
      "committer Alice Example <alice@example.invalid> 1798584517 +0000",
    ]),
  );

  assert.deepEqual(parsed, {
    tree,
    parents: [],
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
    subject: "feat: add export",
  });
});

void test("[RR-005] Given multiple ordered parents, When parsed, Then their evidence order is preserved", () => {
  const parsed = parseGitCommitObject(
    commitObject([
      `tree ${tree}`,
      `parent ${firstParent}`,
      `parent ${secondParent}`,
      "author Alice Example <alice@example.invalid> 1798584517 +0000",
      "committer Alice Example <alice@example.invalid> 1798584517 +0000",
    ]),
  );

  assert.deepEqual(parsed?.parents, [firstParent, secondParent]);
});

void test("[RR-005] Given a malformed captured commit object, When parsed, Then it fails closed", () => {
  const validHeaders = [
    `tree ${tree}`,
    "author Alice Example <alice@example.invalid> 1798584517 +0000",
    "committer Alice Example <alice@example.invalid> 1798584517 +0000",
  ];
  const invalid: readonly [string, string][] = [
    ["missing separator", `tree ${tree}`],
    ["missing headers", commitObject([`tree ${tree}`], "")],
    ["empty subject", commitObject(validHeaders, "")],
    ["carriage return in subject", commitObject(validHeaders, "feat: add export\rBody\n")],
    ["missing tree", commitObject(["parent " + firstParent, ...validHeaders.slice(1)])],
    ["abbreviated tree", commitObject(["tree abc123", ...validHeaders.slice(1)])],
    [
      "abbreviated parent",
      commitObject([`tree ${tree}`, "parent abc123", ...validHeaders.slice(1)]),
    ],
    [
      "duplicate parent",
      commitObject([
        `tree ${tree}`,
        `parent ${firstParent}`,
        `parent ${firstParent}`,
        ...validHeaders.slice(1),
      ]),
    ],
    [
      "unknown header",
      commitObject([...validHeaders.slice(0, 1), "mergetag X", ...validHeaders.slice(1)]),
    ],
    ["missing author", commitObject([`tree ${tree}`, validHeaders[2]!])],
    ["missing committer", commitObject([`tree ${tree}`, validHeaders[1]!])],
    ["duplicate author", commitObject([...validHeaders, validHeaders[1]!])],
    ["duplicate committer", commitObject([...validHeaders, validHeaders[2]!])],
    [
      "empty author name",
      commitObject([
        `tree ${tree}`,
        "author  <alice@example.invalid> 1798584517 +0000",
        validHeaders[2]!,
      ]),
    ],
    [
      "empty author email",
      commitObject([`tree ${tree}`, "author Alice Example <> 1798584517 +0000", validHeaders[2]!]),
    ],
    [
      "missing identity opening",
      commitObject([
        `tree ${tree}`,
        "author Alice Example alice@example.invalid 1798584517 +0000",
        validHeaders[2]!,
      ]),
    ],
    [
      "missing identity closing",
      commitObject([
        `tree ${tree}`,
        "author Alice Example <alice@example.invalid 1798584517 +0000",
        validHeaders[2]!,
      ]),
    ],
    [
      "non-numeric timestamp",
      commitObject([
        `tree ${tree}`,
        "author Alice Example <alice@example.invalid> now +0000",
        validHeaders[2]!,
      ]),
    ],
  ];

  for (const [label, value] of invalid) assert.equal(parseGitCommitObject(value), null, label);
});
