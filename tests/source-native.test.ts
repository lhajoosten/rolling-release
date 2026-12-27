import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { run } from "../src/cli.ts";
import { git } from "../src/controller/local.ts";
import { readReleaseConfig } from "../src/controller/config.ts";
import { planSource } from "../src/source/preview.ts";
import { selfRepository, selfRepositoryId, sourceRelease } from "../src/source/remote.ts";
import { requirePublishedSourceBoundary } from "../src/source/self-consumer.ts";
import { type sourceRefs, verifySourceTags } from "../src/source/lifecycle.ts";

void test("protected Source self-release recovers the exact latest landing after main advances", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "native-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, "init", "-b", "main");
  const commit = async (title: string) => {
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
      title,
    );
    return (await git(root, "rev-parse", "HEAD")).trim();
  };
  await mkdir(join(root, ".rolling-release"));
  await writeFile(join(root, ".rolling-release/config.json"), '{"publishImage":true}\n');
  await writeFile(join(root, "package.json"), '{"name":"fixture","version":"1.2.0"}\n');
  const baseline = await commit("initial");
  await git(root, "tag", "v1.2.0");
  await writeFile(join(root, "feature"), "new");
  const source = await commit("feat: add feature (#1)");
  const plan = await planSource({
    root,
    repository: selfRepository,
    producer: source,
    source,
    baseline,
    previousVersion: "1.2.0",
    changes: [
      { number: 1, title: "feat: add feature", author: "maintainer", requiredAction: null },
    ],
    config: await readReleaseConfig(root, source),
    provider: "source",
  });
  if (plan.kind !== "release") throw new Error("Missing fixture plan");
  for (const [file, data] of plan.files) await writeFile(join(root, file), data);
  const landing = await commit("chore(release): prepare v1.3.0 (#2)");
  const forge = "http://forge.fixture.invalid/api/v1";
  const origin = "http://git.fixture.invalid/@" + selfRepository + ".git";
  await git(root, "remote", "add", "origin", origin);
  const env = {
    ROLLING_RELEASE_ROOT: root,
    ROLLING_RELEASE_SOURCE_OUTPUT: "native",
    ROLLING_RELEASE_SOURCE_SELF_CONSUMER: "true",
    ROLLING_RELEASE_SOURCE_PROTECTED_JOB: "true",
    ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "protected",
    ROLLING_RELEASE_SOURCE_CONTEXT_EVENT: "push",
    ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE: source,
    ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/main",
    ROLLING_RELEASE_SOURCE_CONTEXT_HEAD: landing,
    ROLLING_RELEASE_SOURCE_CONTEXT_FORGE: forge,
    TSS_FORGE_URL: forge,
    TSS_TOKEN: "fixture",
    TSS_REPO: selfRepository,
    TANSTACK_SOURCE_JOB_ID: "fixture",
    TANSTACK_SOURCE_SHA: landing,
  };
  const local = new Map([["refs/tags/v1.2.0", baseline]]);
  const refs = new Map([...local, ["refs/heads/main", landing]]);
  const readRefs: typeof sourceRefs = async (_root, _repo, _tags, url, expected) => {
    assert.equal(url, origin);
    verifySourceTags(local, refs, expected);
    return refs;
  };
  const tag = "v1.3.0";
  const expected = { tag, name: tag, body: plan.review.markdown, draft: false };
  const visible = { ...expected, prerelease: false, files: [], targetOid: landing };
  let protectedTags = false;
  let writes = 0;
  const reader = { release: async () => (writes ? sourceRelease(visible, tag) : null) };
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const prefix = forge + "/repos/" + selfRepository;
    assert.ok(url.startsWith(prefix));
    assert.equal(request.redirect, "error");
    switch (url.slice(prefix.length)) {
      case "":
        return Response.json({ id: selfRepositoryId, visibility: "public", defaultBranch: "main" });
      case "/ci/rules":
        return Response.json([
          { pattern: "main", requirePull: true, requireLinearHistory: true, requireUpToDate: true },
        ]);
      case "/tag-rules":
        return Response.json(protectedTags ? [{ pattern: "v*" }] : []);
      case "/releases/tags/v1.3.0":
        return writes ? Response.json(visible) : new Response(null, { status: 404 });
      case "/releases":
        assert.equal(request.method, "POST");
        assert.equal(request.body, JSON.stringify(expected));
        writes++;
        return Response.json(visible, { status: 201 });
      default:
        throw new Error("Unexpected forge route");
    }
  });
  const output = t.mock.method(console, "log", () => {});
  const preflight = (settings: NodeJS.ProcessEnv) =>
    run("source-protected-preflight", readRefs, settings);
  await assert.rejects(
    preflight({ ...env, ROLLING_RELEASE_SOURCE_OUTPUT: undefined }),
    /requires an explicit registry/u,
  );
  await assert.rejects(
    preflight({ ...env, ROLLING_RELEASE_SOURCE_OCI_REPOSITORY: "https://example.invalid/image" }),
    /Invalid Source release output/u,
  );
  await assert.rejects(preflight(env), /stable tag protection/u);
  protectedTags = true;
  await preflight(env);
  assert.deepEqual(output.mock.calls.at(-1)?.arguments, [
    JSON.stringify({ kind: "preflight", landing, tag, tagged: false, published: false }),
  ]);
  await assert.rejects(
    requirePublishedSourceBoundary(root, landing, refs, reader),
    /retryLanding=/u,
  );
  await writeFile(join(root, "docs"), "main advanced");
  const main = await commit("docs: explain recovery (#3)");
  const retry = {
    ...env,
    TANSTACK_SOURCE_SHA: main,
    ROLLING_RELEASE_SOURCE_CONTEXT_HEAD: main,
    ROLLING_RELEASE_SOURCE_CONTEXT_EVENT: "manual",
    ROLLING_RELEASE_SOURCE_RETRY_LANDING: landing,
  };
  await assert.rejects(preflight(retry), /main advanced/u);
  refs.set("refs/heads/main", main);
  await assert.rejects(
    preflight({ ...retry, ROLLING_RELEASE_SOURCE_RETRY_LANDING: main }),
    /latest release landing/u,
  );
  await assert.rejects(
    preflight({ ...retry, ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "trusted" }),
    /protected workflow context/u,
  );
  await preflight(retry);
  assert.equal(writes, 0);
  // Simulate an interrupted publish after the immutable tag was pushed.
  refs.set("refs/tags/v1.3.0", landing);
  await assert.rejects(
    requirePublishedSourceBoundary(root, main, refs, reader),
    /publication incomplete/u,
  );
  await run("source-protected-publish", readRefs, retry);
  await run("source-protected-publish", readRefs, retry);
  assert.deepEqual(output.mock.calls.at(-1)?.arguments, [
    JSON.stringify({ kind: "published", tag, landing, reused: true }),
  ]);
  assert.equal(writes, 1);
  await requirePublishedSourceBoundary(root, main, refs, reader);
  refs.set("refs/tags/v1.3.0", source);
  await assert.rejects(requirePublishedSourceBoundary(root, main, refs, reader), /conflicts/u);
});
