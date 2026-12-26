import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { run } from "../src/cli.ts";
import { git } from "../src/controller/local.ts";
import { serializeReview } from "../src/controller/review.ts";
import { previewSource, sourceChanges } from "../src/source/preview.ts";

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
  const preview = (rows: unknown) => previewSource(root, repository, baseline, { ...snapshot, pulls: rows });
  const result = await preview([pull]);
  assert.equal(result.writes, false);
  assert.equal(result.kind, "release");
  if (result.kind !== "release") throw new Error("Expected a release preview");
  assert.equal(result.review.version, "1.3.0");
  assert.match(result.review.markdown, /enable export/u);
  assert.equal(result.files.get(".rolling-release/review.json"), serializeReview(result.review));
  assert.equal(result.files.get("CHANGELOG.md"), previous.replace("## v1.2.3", result.review.markdown + "\n## v1.2.3"));
  assert.match(String(result.files.get("package.json")), /1\.3\.0/u);
  assert.equal((await preview([{ ...pull, title: "docs(widget): explain export" }])).kind, "pending");
  await assert.rejects(preview([]), /Missing Source PR/u);
  await assert.rejects(preview([pull, { ...pull, number: 8 }]), /Ambiguous/u);
  await assert.rejects(preview([{ ...pull, repository: "other/widget" }]), /unsupported/u);
  await assert.rejects(preview([{ ...pull, head: baseline }]), /tree differs/u);
  await assert.rejects(preview([{ ...pull, parent: source }]), /parent/u);
  await assert.rejects(preview([{ ...pull, headRef: "release/next" }]), /unsupported/u);
  await assert.rejects(sourceChanges(root, repository, source, source, [pull]), /exactly/u);
  assert.equal(await git(root, "status", "--porcelain"), "");
});
