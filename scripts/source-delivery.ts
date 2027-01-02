import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

type Release = { targetOid: string; tag: string; body: string };
type Run = {
  workflow: string;
  workflowFile: string;
  trust: string;
  ref: string;
  event: string;
  conclusion: string;
  headSha: string;
  jobs: { key: string; conclusion: string }[];
};
type Mirror = {
  target_commitish: string;
  tag_name: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  assets: unknown[];
};
const repo = "lhajoosten/rolling-release";
const source = "https://source.tanstack.com/@" + repo;
const mirror = "https://github.com/" + repo + ".git";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const api = (path: string) => JSON.parse(run("src", "api", "repos/" + repo + "/" + path));
function command(bin: string, args: string[]) {
  return spawnSync(bin, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 1200000,
    maxBuffer: 16777216,
  });
}
function run(bin: string, ...args: string[]) {
  const result = command(bin, args);
  if (result.status !== 0) throw Error(bin + " " + args[0] + " failed");
  return result.stdout.trimEnd();
}

export function verifyRun(runInfo: Run, sha: string) {
  assert.equal(runInfo.workflow, "rolling-release");
  assert.equal(runInfo.workflowFile, ".source/workflows/rolling-release.ts");
  assert.equal(runInfo.trust, "protected");
  assert.equal(runInfo.ref, "refs/heads/main");
  assert.equal(runInfo.event, "push");
  assert.equal(runInfo.conclusion, "success");
  assert.equal(runInfo.headSha, sha);
  assert.equal(runInfo.jobs.find((job) => job.key === "publish")?.conclusion, "success");
}

function proof(dir: string, sha: string, tag: string) {
  const runs: { headSha: string; conclusion: string; databaseId: string }[] = JSON.parse(
    run(
      "src",
      "run",
      "list",
      "-R",
      repo,
      "-w",
      "rolling-release",
      "-b",
      "main",
      "-e",
      "push",
      "-c",
      sha,
      "--json",
      "databaseId,headSha,conclusion",
    ),
  );
  const id = runs.find((item) => item.headSha === sha && item.conclusion === "success")?.databaseId;
  if (!id) return null;
  assert.match(id, /^[a-f0-9-]{36}$/u);
  verifyRun(api("ci/runs/" + id), sha);
  run("src", "run", "download", id, "-R", repo, "-n", "release-evidence", "-D", dir);
  const extract = (path: string) => run("tar", "xOzf", join(dir, "release-evidence"), path);
  const raw = extract("release-receipt.json");
  const marker = [
    "publish",
    "Verify and publish the merged App release",
    "Verified Source release " + tag + " " + sha + " " + digest(raw),
  ].join("\t");
  assert.ok(run("src", "run", "view", id, "-R", repo, "--log").split("\n").includes(marker));
  const receipt = JSON.parse(raw);
  assert.equal(receipt.repo, repo);
  assert.equal(receipt.sha, sha);
  assert.equal(receipt.tag, tag);
  assert.ok(Number.isSafeInteger(receipt.number));
  const pr = api("pulls/" + receipt.number);
  assert.equal(pr.state, "merged");
  assert.equal(pr.author, "rolling-release[app]");
  assert.equal(pr.headSha, receipt.head);
  assert.equal(pr.mergeCommitSha, sha);
  return { receipt, review: extract(".rolling-release/review.json") };
}

function checkout(dir: string, release: Release, evidence: NonNullable<ReturnType<typeof proof>>) {
  const { tag, targetOid: sha, body } = release;
  const path = join(dir, "checkout");
  run("git", "clone", "--quiet", "--single-branch", "--branch", "main", source + ".git", path);
  const git = (...args: string[]) => run("git", "-C", path, ...args);
  git("fetch", "--no-tags", "origin", "refs/tags/" + tag);
  assert.equal(git("rev-parse", "FETCH_HEAD"), sha);
  git("merge-base", "--is-ancestor", sha, "HEAD");
  git("checkout", "--detach", sha);
  assert.equal(git("status", "--porcelain"), "");
  const raw = git("show", "HEAD:.rolling-release/review.json");
  assert.equal(raw, evidence.review);
  assert.equal(digest(raw + "\n"), evidence.receipt.review);
  const review = JSON.parse(raw);
  assert.equal(review.repository, repo);
  assert.equal(review.provider, "source");
  assert.equal(review.source, git("log", "-1", "--format=%P"));
  assert.equal(review.plan.digest, evidence.receipt.plan);
  assert.equal(review.publishImage, true);
  assert.equal("v" + review.plan.version, tag);
  assert.equal("v" + JSON.parse(git("show", "HEAD:package.json")).version, tag);
  assert.equal(body, git("show", "HEAD:CHANGELOG.md").split(/^## /mu)[1]?.trimEnd());
  assert.equal(digest(body), evidence.receipt.notes);
  return path;
}

export function verifyMirror(release: Release, ref: string, existing: Mirror | null) {
  if (ref) assert.equal(ref, release.targetOid + "\trefs/tags/" + release.tag);
  if (!existing) return;
  assert.ok(ref);
  assert.equal(existing.target_commitish, release.targetOid);
  assert.equal(existing.tag_name, release.tag);
  assert.equal(existing.name, release.tag);
  assert.equal(existing.body, release.body);
  assert.equal(existing.draft, false);
  assert.equal(existing.prerelease, false);
  assert.deepEqual(existing.assets, []);
}
function github(release: Release) {
  const ref = run("git", "ls-remote", "--refs", mirror, "refs/tags/" + release.tag);
  const query = command("gh", ["api", "repos/" + repo + "/releases/tags/" + release.tag]);
  const result = JSON.parse(query.stdout);
  if (query.status !== 0) assert.equal(String(result.status), "404");
  const existing = query.status === 0 ? result : null;
  verifyMirror(release, ref, existing);
  return { ref, existing };
}
function publishMirror(release: Release, path: string, dir: string) {
  const { tag, targetOid: sha, body } = release;
  const { ref, existing } = github(release);
  if (existing) return;
  if (!ref)
    run(
      "git",
      "-C",
      path,
      "-c",
      "credential.helper=",
      "-c",
      "credential.https://github.com.helper=!gh auth git-credential",
      "push",
      "--no-follow-tags",
      mirror,
      sha + ":refs/tags/" + tag,
    );
  const notes = join(dir, "notes.md");
  writeFileSync(notes, body, { flag: "wx" });
  run(
    "gh",
    "release",
    "create",
    tag,
    "-R",
    repo,
    "--verify-tag",
    "--target",
    sha,
    "--title",
    tag,
    "--latest",
    "--notes-file",
    notes,
  );
  assert.ok(github(release).existing);
}

function registry(tag: string) {
  const result = command("docker", ["buildx", "imagetools", "inspect", repo + ":" + tag]);
  const hub = JSON.parse(
    run(
      "curl",
      "-sS",
      "--max-time",
      "30",
      "https://hub.docker.com/v2/repositories/" + repo + "/tags/" + tag,
    ),
  );
  if (result.status !== 0) {
    assert.equal(result.stderr.trim(), "ERROR: docker.io/" + repo + ":" + tag + ": not found");
    assert.equal(hub.message, "httperror 404: tag '" + tag + "' not found");
    return null;
  }
  assert.match(hub.digest, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(result.stdout.match(/^Digest:\s+(sha256:[a-f0-9]{64})$/mu)?.[1], hub.digest);
  return hub.digest;
}

function checkImage(image: string, release: Release) {
  const labels = JSON.parse(
    run("docker", "image", "inspect", image, "--format", "{{json .Config.Labels}}"),
  );
  assert.equal(labels["org.opencontainers.image.revision"], release.targetOid);
  assert.equal(labels["org.opencontainers.image.source"], source);
  assert.equal(labels["org.opencontainers.image.version"], release.tag.slice(1));
  assert.equal(
    run(
      "docker",
      "run",
      "--rm",
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      image,
      "--version",
    ),
    release.tag.slice(1),
  );
}

// Docker's .Id can be a config, a platform manifest or an index depending
// on the image store. Hash the actual linux/amd64 config bytes in both cases.
export function platformConfig(image: string) {
  const dir = mkdtempSync(join(tmpdir(), "rr-config-"));
  try {
    const file = join(dir, "image.tar");
    run("docker", "image", "save", "--platform", "linux/amd64", "--output", file, image);
    const entries = JSON.parse(run("tar", "xOf", file, "manifest.json"));
    assert.equal(entries.length, 1);
    const name = entries[0].Config;
    assert.match(name, /^(?:blobs\/sha256\/[a-f0-9]{64}|[a-f0-9]{64}\.json)$/u);
    const config = command("tar", ["xOf", file, name]);
    assert.equal(config.status, 0);
    const data = JSON.parse(config.stdout);
    assert.equal(data.os, "linux");
    assert.equal(data.architecture, "amd64");
    return "sha256:" + digest(config.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type ImageTransport = {
  read: () => string | null;
  build: () => string;
  push: () => string;
  pull: (manifest: string) => string;
};
export function transferImage(io: ImageTransport) {
  const existing = io.read();
  if (existing) {
    io.pull(existing);
    return existing;
  }
  const tested = io.build();
  assert.equal(io.read(), null);
  const pushed = io.push().match(/digest: (sha256:[a-f0-9]{64}) size: [0-9]+$/u)?.[1];
  assert.ok(pushed);
  assert.equal(io.read(), pushed);
  assert.equal(io.pull(pushed), tested);
  return pushed;
}

function buildImage(release: Release, path: string) {
  const { tag, targetOid: sha } = release;
  const local = "rr-local:" + sha;
  run(
    "docker",
    "buildx",
    "build",
    "--platform",
    "linux/amd64",
    "--load",
    "--build-arg",
    "TOOL_VERSION=" + tag.slice(1),
    "--build-arg",
    "SOURCE_REVISION=" + sha,
    "--build-arg",
    "SOURCE_URL=" + source,
    "--file",
    join(path, "container/Dockerfile"),
    "-t",
    local,
    path,
  );
  const id = run("docker", "image", "inspect", local, "--format", "{{.Id}}");
  checkImage(id, release);
  return id;
}

function publishImage(release: Release, path: string) {
  const { tag } = release;
  let id: string;
  return transferImage({
    read: () => registry(tag),
    build: () => {
      id = buildImage(release, path);
      return platformConfig(id);
    },
    push: () => {
      run("docker", "tag", id, repo + ":" + tag);
      return run("docker", "push", repo + ":" + tag);
    },
    pull: (manifest) => {
      const image = repo + "@" + manifest;
      run("docker", "pull", "--platform", "linux/amd64", image);
      checkImage(image, release);
      return platformConfig(image);
    },
  });
}

function deliver(tag: string, dir: string) {
  const result = command("src", ["api", "repos/" + repo + "/releases/tags/" + tag]);
  if (result.status !== 0) {
    assert.equal(JSON.parse(result.stdout).error, repo + " has no release of tag " + tag);
    return false;
  }
  const release = JSON.parse(result.stdout);
  assert.equal(release.tag, tag);
  assert.equal(release.name, tag);
  assert.equal(release.latest, true);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  assert.match(release.targetOid, /^[0-9a-f]{40}$/u);
  const evidence = proof(dir, release.targetOid, tag);
  if (!evidence) return false;
  const path = checkout(dir, release, evidence);
  github(release);
  const image = publishImage(release, path);
  publishMirror(release, path, dir);
  assert.equal(registry(tag), image);
  console.log("Verified Source, Docker Hub and GitHub", tag, release.targetOid, image);
  return true;
}

async function main([tag, option]: string[]) {
  assert.ok(tag);
  assert.match(tag, /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u);
  assert.ok(!option || option === "--follow");
  for (;;) {
    const dir = mkdtempSync(join(tmpdir(), "rr-delivery-"));
    try {
      if (deliver(tag, dir)) return;
      if (!option) throw Error("Waiting for successful protected publication");
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
    await sleep(60000);
  }
}
if (import.meta.main) await main(process.argv.slice(2));
