import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { verifyProposal, verifyRetry } from "./source-landing.mjs";
import { writeFileSync } from "node:fs";

import { sourceTarget, releaseFiles } from "./source-target.mjs";
const target = sourceTarget(process.argv[2]);
const repo = target.repo;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const digest = (data) => createHash("sha256").update(data).digest("hex");
const root = process.env.TSS_FORGE_URL?.replace(/\/$/u, "");
const token = process.env.TSS_TOKEN;
const sha = process.env.RR_LANDING;
assert.equal(process.env.TSS_REPO, repo);
assert.equal(process.env.TANSTACK_SOURCE_REPOSITORY, repo);
assert.ok(token && process.env.TANSTACK_SOURCE_JOB_ID);
assert.ok(
  ["http://api.tanstack-source.internal/api/v1", "https://source.tanstack.com/api/v1"].includes(
    root,
  ),
);
const current = git("rev-parse", "HEAD");
if (target.ecosystem === "cargo") assert.equal(sha, current);
verifyRetry(sha, current, git);
const landingFile = (path) => execFileSync("git", ["show", sha + ":" + path]);

async function api(path, method = "GET", body, optional = false) {
  const response = await fetch(root + "/repos/" + repo + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw Error(method + " " + path + " HTTP " + String(response.status));
  return method === "GET" ? response.json() : undefined;
}

const reviewBytes = landingFile(".rolling-release/review.json");
const review = JSON.parse(reviewBytes);
const version = review.plan.version;
const tag = "v" + version;
const title = "chore(release): " + tag;
const subject = git("log", "-1", "--format=%s", sha);
const number = Number(/ \(#([1-9]\d*)\)$/u.exec(subject)?.[1]);
assert.ok(Number.isSafeInteger(number));
assert.equal(subject, title + " (#" + String(number) + ")");
assert.match(version, /^\d+\.\d+\.\d+$/u);
assert.equal(review.repository, repo);
assert.equal(review.provider, "source");
assert.equal(review.releaseBranch, "main");
assert.equal(review.source, git("log", "-1", "--format=%P", sha));
assert.equal(review.source, review.producer);
assert.equal(review.publishImage, true);
assert.match(review.plan.digest, /^sha256:[a-f0-9]{64}$/u);
const files = releaseFiles(target, review.scope, review.validation);
assert.deepEqual(git("diff", "--no-renames", "--name-only", review.source, sha).split("\n"), [
  ".rolling-release/review.json",
  ...files,
]);
assert.deepEqual(
  review.files,
  files.map((path) => ({ path, sha256: digest(landingFile(path)) })),
);
if (target.ecosystem === "node") {
  assert.equal(JSON.parse(landingFile("package.json")).version, version);
} else {
  const { verifyCargoLanding } = await import("./source-cargo.ts");
  const baseline = review.plan.baseline;
  assert.equal(baseline.kind, "stable-tag");
  assert.equal(baseline.reference, "v" + baseline.version);
  assert.match(baseline.version, /^\d+\.\d+\.\d+$/u);
  assert.equal(
    git("rev-parse", "refs/tags/" + baseline.reference + "^{commit}"),
    baseline.commitSha,
  );
  assert.equal(git("merge-base", baseline.commitSha, review.source), baseline.commitSha);
  verifyCargoLanding(
    git("ls-tree", "-r", "--name-only", review.source).split("\n"),
    (path) => execFileSync("git", ["show", review.source + ":" + path], { encoding: "utf8" }),
    (path) => landingFile(path).toString("utf8"),
    baseline.version,
    version,
  );
}
const body = landingFile("CHANGELOG.md").toString("utf8").split(/^## /mu)[1]?.trimEnd();
assert.ok(body?.startsWith("Release: " + tag + " - (" + review.date + ")"));

async function verifyLanding() {
  if (target.ecosystem === "cargo") assert.equal((await api("")).id, target.id);
  assert.equal((await api("/commits/main")).sha, current);
  const pr = await api("/pulls/" + String(number));
  assert.equal(pr.number, number);
  assert.equal(pr.author, "rolling-release[app]");
  assert.equal(pr.mergedBy, target.merger);
  assert.equal(pr.headRepo, repo);
  assert.equal(pr.head, "release/next");
  assert.equal(pr.base, "main");
  assert.equal(pr.state, "merged");
  assert.equal(pr.draft, false);
  assert.equal(pr.title, title);
  assert.equal(pr.mergeCommitSha, sha);
  assert.match(pr.headSha, /^[a-f0-9]{40}$/u);
  const proposal = await api("/commits/" + pr.headSha);
  assert.equal(proposal.sha, pr.headSha);
  if (target.ecosystem === "cargo") {
    assert.equal(proposal.author.name, "rolling-release[app]");
    assert.equal(proposal.title, title);
  }
  verifyProposal(pr.baseSha, review.source, proposal.parents, proposal.tree, sha, git);
  return pr.headSha;
}

const path = "/releases/tags/" + tag;
const ref = "refs/tags/" + tag;
const readTag = () => git("ls-remote", "--refs", "origin", ref).split(/\s/u)[0];
async function verifiedRelease() {
  const release = await api(path);
  assert.equal(release.tag, tag);
  assert.equal(release.targetOid, sha);
  assert.equal(release.name, tag);
  assert.equal(release.body, body);
  assert.equal(release.prerelease, false);
  assert.deepEqual(release.files, []);
  return release;
}
const head = await verifyLanding();
const before = readTag();
const existing = await api(path, "GET", undefined, true);
if (!before) {
  assert.equal(existing, null);
  git("push", "origin", sha + ":" + ref);
}
assert.equal(readTag(), sha);
if (!existing) await api("/releases", "POST", { tag, name: tag, body, draft: true });
if ((await verifiedRelease()).draft) {
  assert.equal(await verifyLanding(), head);
  assert.equal(readTag(), sha);
  await api(path, "PATCH", { draft: false });
}
assert.equal((await verifiedRelease()).draft, false);
const receipt = {
  repo,
  tag,
  sha,
  number,
  head,
  plan: review.plan.digest,
  review: digest(reviewBytes),
  notes: digest(body),
};
writeFileSync("release-receipt.json", JSON.stringify(receipt) + "\n", { flag: "wx" });
console.log("Verified Source release", tag, sha, digest(JSON.stringify(receipt)));
