import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// Load the actual callbacks with a recording SDK. No live forge or Docker writes.
const fixture = `export const push=o=>o,manual=o=>o,setup={node:o=>o},artifact=spec=>({do:ctx=>{ctx.artifact=spec}});
export function defineWorkflow(name){return {name,jobs:{},job(id,spec){this.jobs[id]=spec;return this}}}`;
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (id === "@tanstack-source/ci")
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(fixture) };
    return next(id, ctx);
  },
});
const { rollingRelease, releasePlan } = await import("../../.source/rolling-release.ts");
hooks.deregister();
const revision = "1".repeat(40);
const head = "2".repeat(40);
function context(project, diff = 1) {
  const calls = [],
    outputs = {};
  function sh(strings, ...args) {
    calls.push(String.raw(strings, ...args));
  }
  sh.nothrow = (strings, ...args) =>
    String.raw(strings, ...args) === "sha256sum release-image.tar"
      ? { code: 0, stdout: "a".repeat(64) + "  release-image.tar" }
      : { code: diff };
  return {
    calls,
    outputs,
    sh,
    trust: "protected",
    ref: "refs/heads/main",
    head,
    before: "3".repeat(40),
    env: { TSS_REPO: "lhajoosten/" + project, TSS_FORGE_URL: "http://runner.invalid/api/v1" },
    event: "push",
    inputs: {},
    vars: {},
    needs: { publish: { outputs } },
    setOutput(k, v) {
      outputs[k] = v;
    },
  };
}

test("consumer runtime checkout always requires a supported repository and immutable revision", () => {
  for (const config of [
    { project: "other", revision },
    { project: "lint-gate", revision: "main" },
  ])
    assert.throws(() => rollingRelease(config));
});
for (const project of ["rolling-release", "lint-gate", "upkeep-bot"]) {
  const self = project === "rolling-release";
  const { jobs } = rollingRelease(self ? undefined : { project, revision });
  const { proposal, publish, preview } = jobs;
  const image = jobs["docker-hub"];
  const tag = publish.steps.at(-1).do,
    build = image.steps.at(-1).do;
  test(project + " binds the image to the successful protected publish job", async () => {
    const ctx = context(project);
    assert.deepEqual(publish.permissions, { push: ["tags"] });
    assert.deepEqual(proposal.permissions, { push: ["release/next"], pulls: "create" });
    assert.equal(preview.permissions, undefined);
    assert.equal(image.permissions, undefined);
    assert.equal(image.secrets, undefined);
    assert.deepEqual(image.needs, ["publish"]);
    if (!self)
      for (const job of Object.values(jobs))
        assert.deepEqual(job.checkout.extra, [
          { repo: "lhajoosten/rolling-release", ref: revision, path: "release-provider" },
        ]);
    assert.equal(publish.if(ctx), true);
    assert.equal(image.if(ctx), false);
    await tag(ctx);
    assert.equal(ctx.outputs.landing, head);
    assert.match(
      ctx.calls.at(-1),
      self
        ? /source-protected-publish/
        : /release-provider\/integrations\/source\/release-preview.mjs --publish/,
    );
    assert.equal(image.if(ctx), true);
    await build(ctx);
    assert.match(
      ctx.calls.at(-1),
      new RegExp("source-docker.sh " + project + " " + head + " --export$"),
    );
    assert.equal(ctx.artifact.name, "release-image");
    assert.equal(ctx.outputs.archiveSha256, "a".repeat(64));
  });
  test(
    project +
      " does not publish on planning, unrelated pushes, invalid context or failed publication",
    async () => {
      const ordinary = context(project, 0);
      await tag(ordinary);
      assert.equal(image.if(ordinary), false);
      const manual = { ...context(project), event: "manual" };
      assert.equal(publish.if(manual), false);
      assert.equal(proposal.if(manual), true);
      manual.inputs.preview = true;
      assert.equal(preview.if(manual), true);
      assert.equal(publish.if(manual), false);
      assert.equal(proposal.if(manual), false);
      for (const patch of [
        { trust: "untrusted" },
        { ref: "refs/heads/topic" },
        { env: { TSS_REPO: "other/repo" } },
      ]) {
        const bad = { ...context(project), ...patch };
        await assert.rejects(tag(bad));
        assert.equal(image.if(bad), false);
        bad.outputs.landing = head;
        await assert.rejects(build(bad));
      }
      const failed = context(project);
      failed.setOutput = () => assert.fail("premature success");
      failed.sh = new Proxy(failed.sh, {
        apply(fn, receiver, args) {
          if (/source-protected-publish|--publish/.test(String.raw(...args)))
            throw Error("publisher failed");
          return Reflect.apply(fn, receiver, args);
        },
      });
      await assert.rejects(tag(failed), /publisher failed/);
      assert.equal(image.if(failed), false);
    },
  );
  test(project + " proposes on a protected push and skips the release landing", async () => {
    const plan = proposal.steps.at(-1).do;
    const normal = context(project, 0);
    assert.equal(proposal.if(normal), true);
    await plan(normal);
    assert.match(normal.calls.at(-1), self ? /source-propose/ : /DRAFT_EVENT=push.*--draft/);
    const landed = context(project);
    await plan(landed);
    assert.deepEqual(landed.calls, []);
    const other = { ...normal, ref: "refs/heads/release/next" };
    await assert.rejects(plan(other));
    if (!self) {
      const untrusted = { ...normal, trust: "trusted" };
      assert.equal(proposal.if(untrusted), false);
      await assert.rejects(plan(untrusted));
    }
  });
  test(project + " imageCheck never publishes or exports an archive", async () => {
    const ctx = { ...context(project), event: "manual", inputs: { imageCheck: head } };
    assert.equal(proposal.if(ctx), false);
    assert.equal(publish.if(ctx), true);
    await tag(ctx);
    assert.equal(ctx.calls.length, 0);
    await build(ctx);
    assert.match(ctx.calls.at(-1), / --build$/);
    assert.equal(ctx.artifact, undefined);
  });
}

test("metadata stays offline, scoped to the protected revision and independent of preview", async () => {
  const repository = "lhajoosten/product-tree";
  const images = [
    { name: "web", title: "Web", description: "A web app", dockerfile: "web/Dockerfile" },
    { name: "api", title: "API", description: "A server" },
  ];
  const config = { repository, images };
  const { jobs } = releasePlan({ ...config, previewRevision: revision });
  assert.deepEqual(Object.keys(jobs), ["metadata", "preview"]);
  const { metadata, preview } = jobs;
  assert.deepEqual(metadata.egress, []);
  for (const job of Object.values(jobs)) {
    assert.equal(job.permissions, undefined);
    assert.equal(job.secrets, undefined);
  }
  const ctx = { ...context("product-tree"), event: "manual" };
  assert.equal(metadata.if(ctx), true);
  assert.equal(preview.if(ctx), false);
  const run = metadata.steps[0].do;
  await run(ctx);
  assert.ok(ctx.calls[0].includes("docker.io/" + repository + ":web-sha-" + head));
  assert.ok(ctx.calls[0].includes("docker.io/" + repository + ":api-sha-" + head));
  await metadata.steps[1].do(ctx);
  assert.deepEqual(ctx.artifact, {
    name: "docker-hub-metadata",
    paths: ["docker-hub.json"],
    retentionDays: 3,
  });
  ctx.inputs.preview = true;
  assert.equal(metadata.if(ctx), false);
  assert.equal(preview.if(ctx), true);
  await preview.steps[1].do(ctx);
  assert.equal(ctx.calls.at(-1), "node release-provider/integrations/source/release-preview.mjs");
  for (const change of [
    { event: "push" },
    { trust: "untrusted" },
    { head: "bad" },
    { ref: "refs/heads/topic" },
    { env: { TSS_REPO: "other/repo" } },
  ]) {
    for (const action of [run, preview.steps[1].do])
      await assert.rejects(action({ ...ctx, ...change }), /protected main/);
  }
});

test("one image needs no runtime provider checkout or preview", async () => {
  const images = [{ name: "cli", title: "CLI", description: "Example" }];
  const repository = "example/tool";
  const { jobs } = releasePlan({ repository, images });
  assert.deepEqual(Object.keys(jobs), ["metadata"]);
  assert.equal(jobs.metadata.checkout, undefined);
  const ctx = { ...context("tool"), event: "manual", env: { TSS_REPO: repository } };
  await jobs.metadata.steps[0].do(ctx);
  assert.ok(ctx.calls[0].includes("docker.io/example/tool:sha-" + head));
  assert.throws(() => releasePlan({ repository, images, previewRevision: revision }));
  assert.throws(() => releasePlan({ repository, images: images.concat(images) }));
  assert.throws(() => releasePlan({ repository, images: [] }));
});

test("the public preview project cannot enter a draft or publication job", async () => {
  const { spawnSync } = await import("node:child_process");
  for (const mode of ["--draft", "--publish", "--inspect-landing"]) {
    const result = spawnSync(process.execPath, ["integrations/source/release-preview.mjs", mode], {
      env: { TSS_REPO: "lhajoosten/product-tree" },
      encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsupported Source release repository/);
  }
});
