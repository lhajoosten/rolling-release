import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkEvidence,
  hostedRecipe,
  hubDigest,
  scopeFailure,
  hubAuth,
  publishOnce,
  recipe,
  requireWriter,
  target,
} from "./publish-image.mjs";

const landing = "1".repeat(40);
const t = target("rolling-release", "v1.3.1", landing);
const hash = "sha256:" + "a".repeat(64);
const id = "sha256:" + "b".repeat(64);

test("only fixed repositories, stable versions and full landing IDs are accepted", () => {
  assert.equal(t.ref, "docker.io/lhajoosten/rolling-release:v1.3.1");
  for (const name of ["observabot", "../lint-gate", "someone/rolling-release"])
    assert.throws(() => target(name, t.tag, landing));
  for (const tag of ["latest", "v01.0.0", "v1", "v1.2.3-rc1", "v1.2.3\n"])
    assert.throws(() => target(t.name, tag, landing));
  assert.throws(() => target(t.name, t.tag, "HEAD"));
});

test("the reviewed tree, merge, repository and exact release notes must agree", () => {
  const pr = {
    number: 1,
    state: "merged",
    draft: false,
    author: "tanstack-source",
    headRepo: t.repo,
    base: "main",
    head: "release/next",
    headSha: "2".repeat(40),
    title: "chore(release): prepare " + t.tag,
    body: "## v1.3.1\n\nChanges",
    mergeCommitSha: landing,
  };
  const head = { sha: pr.headSha, tree: "3".repeat(40) };
  const release = {
    targetOid: landing,
    tag: t.tag,
    name: t.tag,
    body: pr.body,
    draft: false,
    prerelease: false,
  };
  const check = (p = {}, h = {}, r = {}) =>
    checkEvidence(t, 1, head.tree, { ...pr, ...p }, { ...head, ...h }, { ...release, ...r });
  check();
  for (const edit of [
    { base: "dev" },
    { state: "open" },
    { body: "" },
    { author: "other" },
    { headRepo: "fork/project" },
    { mergeCommitSha: pr.headSha },
  ])
    assert.throws(() => check(edit));
  assert.throws(() => check({}, { tree: landing }));
  for (const edit of [
    { body: "changed" },
    { targetOid: pr.headSha },
    { draft: true },
    { prerelease: true },
    { name: "other" },
  ])
    assert.throws(() => check({}, {}, edit));
});

test("only an explicit missing tag at the chosen destination permits a push", () => {
  const errinfo = { namespace: "lhajoosten", repository: t.name, tag: t.tag };
  assert.equal(hubDigest(t, { status: 404, data: { errinfo } }), null);
  assert.equal(hubDigest(t, { status: 200, data: { name: t.tag, digest: hash } }), hash);
  for (const status of [403, 404, 429, 503])
    assert.throws(() => hubDigest(t, { status, data: {} }));
  assert.throws(() =>
    hubDigest(t, { status: 404, data: { errinfo: { ...errinfo, tag: "latest" } } }),
  );
  assert.throws(() => hubDigest(t, { status: 200, data: { name: t.tag, digest: "unknown" } }));
});

test("use the released lockfile toolchain and a locked, isolated Lint Gate build", () => {
  const original = "FROM base\nRUN npm install --global pnpm@12.14.0\n";
  assert.equal(
    recipe(t, original, "pnpm@12.31.0"),
    "FROM base\nRUN npm install --global pnpm@12.31.0\n",
  );
  assert.throws(() => recipe(t, original, "pnpm@latest"));
  const lint = target("lint-gate", "v0.11.0", landing);
  const compiled = recipe(lint, "COPY --chmod=755 lint-gate /usr/local/bin/lint-gate");
  assert.match(compiled, /cargo build --locked --release --bin lint-gate/);
  assert.match(compiled, /COPY --from=compiler --chmod=755/);
  assert.throws(() => recipe(lint, "FROM other"));
  assert.equal(recipe(target("upkeep-bot", "v0.13.0", landing), original), original);
});

const forbidDocker = () => assert.fail("Unexpected Docker operation");

test("stop before writing on changed Source evidence or an existing version", async () => {
  await assert.rejects(
    publishOnce(
      t,
      id,
      () => {
        throw Error("Moved");
      },
      () => null,
      forbidDocker,
    ),
    /Moved/,
  );
  await assert.rejects(
    publishOnce(
      t,
      id,
      () => {},
      () => hash,
      forbidDocker,
    ),
    /overwrite/,
  );
});

test("push exactly one version and require independent readback by digest", async () => {
  const calls = [];
  const run = (...args) => {
    calls.push(args);
    return args[1] === "inspect" ? id : "v1.3.1: digest: " + hash + " size: 1301";
  };
  const result = await publishOnce(
    t,
    id,
    () => {},
    () => null,
    run,
    (...args) => args,
  );
  assert.deepEqual(result, [t, hash, id]);
  assert.deepEqual(calls, [
    ["image", "tag", id, t.ref],
    ["image", "inspect", "--format", "{{.Id}}", t.ref],
    ["image", "push", t.ref],
  ]);
  await assert.rejects(
    publishOnce(
      t,
      id,
      () => {},
      () => null,
      () => id,
      () => assert.fail(),
    ),
    /Unknown push outcome/,
  );
  await assert.rejects(
    publishOnce(
      t,
      id,
      () => {},
      () => null,
      run,
      () => {
        throw Error("Conflict");
      },
    ),
    /Conflict/,
  );
});

test("the hosted writer accepts only a native placeholder for this job and project", () => {
  const env = {
    TSS_REPO: t.repo,
    TANSTACK_SOURCE_JOB_ID: "test",
    SOURCE_BUILD_CA: "/job-ca",
    DOCKER_HUB_TOKEN: "tss_ph_" + "x".repeat(40),
  };
  requireWriter(t, env);
  for (const key of Object.keys(env)) assert.throws(() => requireWriter(t, { ...env, [key]: "" }));
  assert.throws(() => requireWriter(t, { ...env, DOCKER_HUB_TOKEN: "raw-credential" }));
  assert.throws(() => requireWriter(t, { ...env, TSS_REPO: "lhajoosten/lint-gate" }));
});
test("hosted builds retain signed HTTPS repositories and use temporary CA mounts", () => {
  const base = "FROM scratch\nRUN apt-get update && apt-get install -y git\nRUN pnpm install\n";
  const transformed = hostedRecipe(base);
  assert.equal(transformed.match(/--mount=type=secret,id=source_ca,required=true/g).length, 2);
  assert.equal(transformed.match(/Acquire::https::CaInfo=/g).length, 2);
  assert.match(transformed, /npm_config_cafile=\/run\/secrets\/source_ca/);
  assert.doesNotMatch(transformed, /COPY|^ENV |trusted=yes|Verify-Peer=false|DOCKER_HUB_TOKEN/m);
});

test("protected builds use Source's cache without changing reviewed base digests", () => {
  const first = "node:26.13.1-alpine3.24@" + hash;
  const second = "rust:1.100.0-slim-trixie@" + id;
  const before = ["FROM " + first + " AS build", "FROM " + second, "FROM scratch"].join("\n");
  assert.equal(
    hostedRecipe(before),
    [
      "FROM mirror.gcr.io/library/" + first + " AS build",
      "FROM mirror.gcr.io/library/" + second,
      "FROM scratch",
    ].join("\n"),
  );
  for (const ref of [
    "node:latest",
    "ubuntu:24.04@sha256:bad",
    "other/repo:1@" + hash,
    "rust:1@" + hash + " extra",
  ]) {
    assert.throws(() => hostedRecipe("FROM " + ref), /digest-pinned/);
  }
  assert.equal(t.ref, "docker.io/lhajoosten/rolling-release:v1.3.1");
});

test("the nested Docker daemon uses job-local VFS storage without changing network isolation", () => {
  const script = readFileSync(new URL("./source-docker.sh", import.meta.url), "utf8");
  assert(script.includes("--feature containerd-snapshotter=false --storage-driver=vfs"));
  assert(script.includes('--data-root="$work/data"'));
  assert(
    script.includes(
      "--bridge=none --iptables=false --ip6tables=false --ip-forward=false --ip-masq=false",
    ),
  );
  assert(script.includes("{{.Driver}}"));
});

test("Docker uses Basic with a job placeholder, never a raw input or offline grant", async () => {
  const env = {
    TSS_REPO: t.repo,
    TANSTACK_SOURCE_JOB_ID: "test",
    SOURCE_BUILD_CA: "/job-ca",
    DOCKER_HUB_TOKEN: "tss_ph_" + "x".repeat(40),
  };
  const auth = hubAuth(t, env);
  assert.equal(Buffer.from(auth, "base64").toString(), "lhajoosten:" + env.DOCKER_HUB_TOKEN);
  assert.throws(
    () => hubAuth(t, { ...env, DOCKER_HUB_TOKEN: "bad-input" }),
    (e) => !String(e).includes("bad-input") && !e.actual,
  );
  let seen;
  const diagnose = (claims) =>
    scopeFailure(t, auth, async (url, opts) => {
      seen = { url, opts };
      return Response.json({
        token: "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".test",
      });
    });
  assert.match(await diagnose({ sub: "" }), /anonymous/);
  assert.equal(seen.url.origin + seen.url.pathname, "https://auth.docker.io/token");
  assert.deepEqual(Object.fromEntries(seen.url.searchParams), {
    service: "registry.docker.io",
    scope: "repository:" + t.repo + ":pull,push",
  });
  assert.equal(seen.opts.redirect, "error");
  assert.equal(seen.opts.headers.Authorization, "Basic " + auth);
  assert.equal(seen.opts.body, undefined);
  const grant = { sub: "user", access: [{ name: t.repo, type: "repository", actions: ["pull"] }] };
  assert.match(await diagnose(grant), /did not grant/);
  grant.access[0].actions.push("push");
  assert.equal(await diagnose(grant), null);
  assert.match(
    await diagnose({ sub: "user", access: [{ ...grant.access[0], actions: "pull,push" }] }),
    /did not grant/,
  );
  assert.match(
    await diagnose({ sub: "user", access: [{ ...grant.access[0], actions: ["push"] }] }),
    /did not grant/,
  );
  grant.access[0].name = "lhajoosten/not-this-project";
  assert.match(await diagnose(grant), /did not grant/);
  assert.equal(
    await scopeFailure(t, auth, async () => {
      throw Error("private");
    }),
    "Could not inspect the Docker Hub grant",
  );
  assert.equal(
    await scopeFailure(t, auth, async () => new Response("private", { status: 403 })),
    "Docker Hub scope request returned HTTP 403",
  );
});

test("the protected writer checks the grant before building or pushing", () => {
  const file = readFileSync(new URL("./publish-image.mjs", import.meta.url), "utf8");
  const guarded = file.slice(file.indexOf('if (mode === "--source-push")'));
  assert.match(
    guarded,
    /^if .*?\{\s+const reason = await scopeFailure\(t, hubAuth\(t, process.env\)\);\s+if \(reason !== null\) throw Error\(reason\);/,
  );
  assert(guarded.indexOf("build(t, input)") > 0);
  assert(guarded.indexOf("hostedPush(t, id, check)") > guarded.indexOf("build(t, input)"));
  assert(!file.includes("error.cmd"));
});
