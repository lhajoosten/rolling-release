import assert from "node:assert/strict";

// Source returns the opening base after a refreshed PR merges. Both immutable
// commits must still have the same single parent and the same reviewed tree.
/**
 * @param {string} base
 * @param {string} source
 * @param {string[]} parents
 * @param {string} tree
 * @param {string} landing
 * @param {(...args:string[])=>string} git
 */
export function verifyProposal(base, source, parents, tree, landing, git) {
  assert.match(base, /^[0-9a-f]{40}$/u);
  assert.equal(git("merge-base", base, source), base);
  assert.deepEqual(parents, [source]);
  assert.equal(tree, git("rev-parse", landing + "^{tree}"));
}

/**
 * @param {string} landing
 * @param {string} current
 * @param {(...args:string[])=>string} git
 */
export function verifyRetry(landing, current, git) {
  assert.match(landing, /^[0-9a-f]{40}$/u);
  if (landing === current) return;
  assert.equal(git("log", "-1", "--format=%P", current), landing);
  const allowed = new Set([
    ".source/workflows/rolling-release.ts",
    "scripts/source-landing.mjs",
    "scripts/source-publish.mjs",
    "tests/source-landing.test.ts",
  ]);
  const paths = git("diff", "--no-renames", "--name-only", landing, current).split("\n");
  assert.ok(
    paths.every((path) => allowed.has(path)),
    "Retry requires a publisher-only repair",
  );
}
