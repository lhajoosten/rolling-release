import assert from "node:assert/strict";
import test from "node:test";

import type { GitObjectFormat } from "../src/domain/git/object-id.ts";
import {
  parseObjectFormat,
  parseTagRecords,
  repositoryFromRemote,
} from "../src/adapters/release-git-records.ts";

const sha1 = "a".repeat(40);
const sha256 = "b".repeat(64);

void test("[RR-004] Given a native object format, When parsed, Then only supported formats are accepted", () => {
  assert.equal(parseObjectFormat("sha1"), "sha1");
  assert.equal(parseObjectFormat("sha256"), "sha256");
  assert.equal(parseObjectFormat("sha512"), null);
});

void test("[RR-004] Given exact tag records, When parsed, Then lightweight and peeled tags stay distinct", () => {
  assert.deepEqual(parseTagRecords("", "sha1"), []);
  assert.deepEqual(parseTagRecords(`refs/tags/v1.2.3\0${sha1}\0\n`, "sha1"), [
    { name: "v1.2.3", objectSha: sha1, commitSha: sha1, peeled: false },
  ]);
  const peeledSha256 = "c".repeat(64);
  assert.deepEqual(parseTagRecords(`refs/tags/v2.0.0\0${sha256}\0${peeledSha256}\n`, "sha256"), [
    { name: "v2.0.0", objectSha: sha256, commitSha: peeledSha256, peeled: true },
  ]);
});

void test("[RR-004] Given malformed tag records, When parsed, Then the snapshot fails closed", () => {
  const invalid: readonly [string, string, GitObjectFormat][] = [
    ["missing ref", `\0${sha1}\0`, "sha1"],
    ["wrong namespace", `refs/heads/v1.2.3\0${sha1}\0`, "sha1"],
    ["missing object", `refs/tags/v1.2.3\0\0`, "sha1"],
    ["abbreviated object", `refs/tags/v1.2.3\0abc1234\0`, "sha1"],
    ["invalid peeled target", `refs/tags/v1.2.3\0${sha1}\0not-an-oid`, "sha1"],
    ["mixed object format", `refs/tags/v1.2.3\0${sha1}\0`, "sha256"],
    ["mixed peeled format", `refs/tags/v1.2.3\0${sha256}\0${sha1}`, "sha256"],
  ];
  for (const [label, stdout, format] of invalid)
    assert.equal(parseTagRecords(stdout, format), null, label);
});

void test("[RR-008] Given local origin URLs, When parsed, Then only exact repository identities are returned", () => {
  assert.equal(repositoryFromRemote("git@source.tanstack.com:acme/widget.git"), "acme/widget");
  assert.equal(repositoryFromRemote("https://source.tanstack.com/@acme/widget"), "acme/widget");
  assert.equal(repositoryFromRemote("https://source.tanstack.com/acme/widget.git"), "acme/widget");
  assert.equal(repositoryFromRemote("https://source.tanstack.com/too/deep/path"), null);
  assert.equal(repositoryFromRemote("/srv/git/widget"), null);
});
