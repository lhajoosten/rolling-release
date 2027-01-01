import assert from "node:assert/strict";
import test from "node:test";
import { verifyProposal, verifyRetry } from "../scripts/source-landing.mjs";
const original = "364b3d83d0c6060dff69daed0bc690e8162bec4c";
const source = "c69bffdf5c1d012f5ee684a0a35b4d0c430172e5";
const landing = "07b9f78b2ac308e1276bb674a77d9ebc1be90b95";
const tree = "899230f6e690f98dd583b72f55ab6aa938dbdb51";
const git = (...args: string[]) => {
  if (args[0] === "merge-base") {
    assert.equal(args[2], source);
    return args[1] === source ? source : original;
  }
  assert.deepEqual(args, ["rev-parse", landing + "^{tree}"]);
  return tree;
};
void test("a refreshed Source draft retains the opening base but lands the final reviewed tree", () => {
  for (const base of [original, source]) verifyProposal(base, source, [source], tree, landing, git);
  assert.throws(() => verifyProposal(landing, source, [source], tree, landing, git));
  assert.throws(() => verifyProposal(original, source, [original], tree, landing, git));
  assert.throws(() => verifyProposal(original, source, [source], original, landing, git));
});
void test("manual replay is bounded to the exact release or one publisher-only repair", () => {
  const current = "a".repeat(40);
  const retryGit = (command: string) =>
    command === "log" ? landing : "scripts/source-publish.mjs";
  verifyRetry(landing, landing, retryGit);
  verifyRetry(landing, current, retryGit);
  assert.throws(() => verifyRetry(source, current, retryGit));
  assert.throws(() =>
    verifyRetry(landing, current, (command: string) =>
      command === "log" ? landing : "package.json",
    ),
  );
  assert.throws(() => verifyRetry("HEAD", current, retryGit));
});
