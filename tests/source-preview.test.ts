import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { run } from "../src/cli.ts";
import { git } from "../src/controller/local.ts";
import { serializeReview } from "../src/controller/review.ts";
import { previewSource, sourceChanges } from "../src/source/preview.ts";
import { planFromSource, verifySourceLanding } from "../src/source/lifecycle.ts";
import { mergedPull, type SourceReader } from "../src/source/remote.ts";

void test("Source write commands always stop before GitHub or credential access", async () => {
  for (const command of ["source-propose", "source-promote", "source-publish", "source-retry"])
    await assert.rejects(run(command), /Source writes disabled/u);
});

void test("Source preview binds a complete linear range and reproduces reviewed bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "source-preview-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, "init", "-b", "main");
  async function commit() {
    await git(root, "add", ".");
    await git(
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "untrusted commit message",
    );
    return (await git(root, "rev-parse", "HEAD")).trim();
  }
  const previous = "# Changelog\n\n## v1.2.3\n\nOriginal bytes.\n";
  await writeFile(join(root, "CHANGELOG.md"), previous);
  await writeFile(join(root, "package.json"), '{"name":"widget","version":"1.2.3"}\n');
  const baseline = await commit();
  await git(root, "tag", "v1.2.3");
  await writeFile(join(root, "feature.txt"), "feature\n");
  const source = await commit();
  const repository = "acme/widget";
  const pull = {
    repository,
    base: "main",
    headRef: "feat/widget",
    state: "merged",
    number: 7,
    title: "feat(widget): add export",
    body: "Required action: enable export",
    author: "alice",
    parent: baseline,
    landing: source,
    head: source,
  };
  const snapshot = {
    schema: 1,
    repository,
    branch: "main",
    baseline,
    previousVersion: "1.2.3",
    source,
    pulls: [pull],
  };
  const preview = (rows: unknown) =>
    previewSource(root, repository, baseline, { ...snapshot, pulls: rows });
  const result = await preview([pull]);
  assert.equal(result.writes, false);
  assert.equal(result.kind, "release");
  if (result.kind !== "release") throw new Error("Expected a release preview");
  assert.equal(result.review.version, "1.3.0");
  assert.match(result.review.markdown, /enable export/u);
  assert.equal(result.files.get(".rolling-release/review.json"), serializeReview(result.review));
  assert.equal(
    result.files.get("CHANGELOG.md"),
    previous.replace("## v1.2.3", result.review.markdown + "\n## v1.2.3"),
  );
  assert.match(String(result.files.get("package.json")), /1\.3\.0/u);
  assert.equal(
    (await preview([{ ...pull, title: "docs(widget): explain export" }])).kind,
    "pending",
  );
  await assert.rejects(preview([]), /Missing Source PR/u);
  await assert.rejects(preview([pull, { ...pull, number: 8 }]), /Ambiguous/u);
  await assert.rejects(preview([{ ...pull, repository: "other/widget" }]), /unsupported/u);
  await assert.rejects(preview([{ ...pull, head: baseline }]), /tree differs/u);
  await assert.rejects(preview([{ ...pull, parent: source }]), /parent/u);
  await assert.rejects(preview([{ ...pull, headRef: "release/next" }]), /unsupported/u);
  await assert.rejects(sourceChanges(root, repository, source, source, [pull]), /exactly/u);
  assert.equal(await git(root, "status", "--porcelain"), "");

  const appAuthor = "upkeep-bot[app]";
  await assert.rejects(preview([{ ...pull, author: appAuthor }]), /Invalid author for PR #7/u);
  const feature = mergedPull(
    {
      ...pull,
      head: pull.headRef,
      baseSha: baseline,
      headSha: source,
      mergeCommitSha: source,
      mergedBy: "maintainer",
      mergedAt: 123,
      headRepo: repository,
      author: appAuthor,
    },
    7,
  );
  let proposal = feature;
  let release: Awaited<ReturnType<SourceReader["release"]>> = null;
  const remote = {
    repository,
    pull: async (number: number) => (number === 7 ? feature : proposal),
    release: async () => release,
  };
  const native = await planFromSource(root, remote, baseline, source, [7]);
  if (native.kind !== "release") throw new Error("Expected a native release preview");
  assert.equal(native.review.version, result.review.version);
  assert.deepEqual(
    native.changes,
    result.changes.map((change) => ({ ...change, author: appAuthor })),
  );
  assert.ok(
    native.review.markdown.includes(
      "[@upkeep-bot&#91;app&#93;](https://source.tanstack.com/apps/upkeep-bot)",
    ),
  );
  await assert.rejects(
    planFromSource(
      root,
      {
        ...remote,
        pull: async () => ({ ...feature, author: "upkeep-bot)[app]" }),
      },
      baseline,
      source,
      [7],
    ),
    /Invalid author for PR #7/u,
  );
  assert.equal(native.files.get("package.json"), result.files.get("package.json"));
  assert.match(native.review.markdown, /https:\/\/source\.tanstack\.com\/@acme\/widget\/pull\/7/u);
  assert.equal(native.review.provider, "source");
  await mkdir(join(root, ".rolling-release"));
  for (const [path, bytes] of native.files) await writeFile(join(root, path), bytes);
  const landing = await commit();
  proposal = {
    ...feature,
    number: 8,
    headRef: "release/next",
    author: "release[app]",
    title: "chore(release): prepare v1.3.0",
    body: native.review.markdown,
    head: landing,
    landing,
    parent: source,
  };
  await writeFile(join(root, "later.txt"), "main advanced\n");
  const main = await commit();
  const refs = new Map([["refs/heads/main", main]]);
  const input = { producer: baseline, proposal: 8, landing, bot: "release[app]", numbers: [7] };
  const check = () => verifySourceLanding(root, remote, refs, input);
  const inspection = await check();
  assert.equal(inspection.landing, landing);
  assert.equal(inspection.approvalVerified, false);
  assert.equal(inspection.tag, "missing");
  assert.equal(inspection.release, "not-visible");
  refs.set("refs/tags/v1.3.0", main);
  await assert.rejects(check(), /tag conflicts/u);
  refs.set("refs/tags/v1.3.0", landing);
  assert.equal((await check()).tag, "matching");
  release = {
    tag: "v1.3.0",
    target: landing,
    name: "v1.3.0",
    body: proposal.body,
    draft: true,
    prerelease: false,
    fileCount: 0,
  };
  assert.equal((await check()).release, "matching-draft");
  release.body = "altered release notes";
  await assert.rejects(check(), /release conflicts/u);
  await assert.rejects(
    verifySourceLanding(root, remote, refs, { ...input, landing: main }),
    /exact landing/u,
  );
  proposal = { ...proposal, head: main, landing: main };
  await assert.rejects(
    verifySourceLanding(root, remote, refs, { ...input, landing: main }),
    /exact landing/u,
  );
});
