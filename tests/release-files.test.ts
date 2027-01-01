import assert from "node:assert/strict";
import test from "node:test";
import { selectReleaseFiles } from "../src/domain/release/files.ts";

void test("Only explicit distribution artifacts are release downloads", () => {
  const files = selectReleaseFiles([
    { name: "dist/rr-linux-amd64", purpose: "distribution", content: "binary" },
    { name: "CHANGELOG.md", purpose: "distribution", content: "notes" },
    { name: ".rolling-release/review.json", purpose: "distribution", content: "review" },
    { name: "release-receipt.json", purpose: "distribution", content: "receipt" },
    { name: "audit.json", purpose: "evidence", content: "audit" },
    { name: "notes.md", purpose: "notes", content: "summary" },
  ]);
  assert.deepEqual([...files.downloads], [["dist/rr-linux-amd64", "binary"]]);
  assert.deepEqual(
    [...files.evidence],
    [
      [".rolling-release/review.json", "review"],
      ["release-receipt.json", "receipt"],
      ["audit.json", "audit"],
    ],
  );
});

void test("A notes-only release keeps evidence without publishing any files", () => {
  const files = selectReleaseFiles([
    { name: "CHANGELOG.md", purpose: "notes", content: "notes" },
    { name: "review.json", purpose: "evidence", content: "review" },
    { name: "release-receipt.json", purpose: "evidence", content: "receipt" },
  ]);
  assert.equal(files.downloads.size, 0);
  assert.equal(files.evidence.size, 2);
});
