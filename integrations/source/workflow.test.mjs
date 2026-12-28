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
const { rollingRelease } = await import("../../.source/rolling-release.ts");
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
