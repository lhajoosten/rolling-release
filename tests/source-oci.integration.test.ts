import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { run } from "../src/cli.ts";
import { readReleaseConfig } from "../src/controller/config.ts";
import { git } from "../src/controller/local.ts";
import { sourceRegistry } from "../src/registry/source.ts";
import type { sourceRefs } from "../src/source/lifecycle.ts";
import { planSource } from "../src/source/preview.ts";

const authority = process.env.SOURCE_OCI_TEST_AUTHORIZATION;
const destination = process.env.SOURCE_OCI_TEST_REPOSITORY;

void test(
  "Source publishes and resumes an exact OCI image in a disposable registry",
  {
    skip: !destination || !authority,
    timeout: 120_000,
  },
  async (t) => {
    if (!destination || !authority || !destination.startsWith("http://127.0.0.1:"))
      throw new Error("The OCI test registry must be disposable and loopback only.");
    const repository = "lhajoosten/source-app-pilot";
    const scratch = await mkdtemp(join(tmpdir(), "source-oci-integration-"));
    t.after(() => rm(scratch, { recursive: true, force: true }));
    const root = join(scratch, "source");
    const docker = join(scratch, "docker");
    await mkdir(root);
    await mkdir(docker);
    await git(root, "init", "-b", "main");
    await git(root, "config", "user.name", "OCI fixture");
    await git(root, "config", "user.email", "fixture@example.invalid");
    const commit = async (title: string) => {
      await git(root, "add", ".");
      await git(root, "-c", "commit.gpgsign=false", "commit", "-m", title);
      return (await git(root, "rev-parse", "HEAD")).trim();
    };
    await mkdir(join(root, ".rolling-release"));
    await writeFile(join(root, ".rolling-release/config.json"), '{"publishImage":true}\n');
    await writeFile(join(root, "package.json"), '{"name":"pilot","version":"0.1.0"}\n');
    await writeFile(join(root, "Dockerfile"), "FROM scratch\nCOPY payload /payload\n");
    await writeFile(join(root, "payload"), "a deterministic local registry fixture\n");
    const baseline = await commit("initial version");
    await git(root, "tag", "v0.1.0");
    await writeFile(join(root, "payload"), "an updated deterministic local registry fixture\n");
    const source = await commit("feat: update fixture");
    const config = await readReleaseConfig(root, source);
    const plan = await planSource({
      root,
      repository,
      producer: baseline,
      source,
      baseline,
      previousVersion: "0.1.0",
      changes: [
        { number: 1, title: "feat: update fixture", author: "fixture", requiredAction: null },
      ],
      config,
      provider: "source",
    });
    if (plan.kind !== "release") throw new Error("Expected the fixture to plan a release.");
    assert.equal(plan.review.version, "0.2.0");
    const tag = "v" + plan.review.version;
    for (const [path, bytes] of plan.files) await writeFile(join(root, path), bytes);
    const landing = await commit("chore(release): prepare " + tag);

    const forge = "http://forge.fixture.invalid/api/v1";
    const origin = "http://git.fixture.invalid/@" + repository + ".git";
    await git(root, "remote", "add", "origin", origin);
    const refs = new Map([
      ["refs/heads/main", landing],
      ["refs/tags/" + tag, landing],
    ]);
    const readRefs: typeof sourceRefs = async (_root, remote, _checkTags, native) => {
      assert.equal(remote.repository, repository);
      assert.equal(native, origin);
      return refs;
    };
    const actualFetch = globalThis.fetch;
    const registryOrigin = new URL(destination).origin;
    let registryWrites = 0;
    let releaseAttempts = 0;
    let published: Record<string, unknown> | null = null;
    t.mock.method(globalThis, "fetch", async (input: string | URL, options: RequestInit) => {
      const url = String(input);
      if (new URL(url).origin === registryOrigin) {
        if (options.method === "POST" || options.method === "PUT") registryWrites++;
        return actualFetch(input, options);
      }
      const prefix = forge + "/repos/" + repository;
      assert.ok(url.startsWith(prefix));
      switch (url.slice(prefix.length)) {
        case "":
          return Response.json({
            id: "11719152-f6ba-441b-b92a-0b72d1a4cce5",
            visibility: "private",
            defaultBranch: "main",
          });
        case "/ci/rules":
          return Response.json([
            {
              pattern: "main",
              requirePull: true,
              requireUpToDate: true,
              requireLinearHistory: true,
            },
          ]);
        case "/tag-rules":
          return Response.json([{ pattern: "v*" }]);
        case "/releases/tags/" + tag:
          return published ? Response.json(published) : new Response(null, { status: 404 });
        case "/releases": {
          assert.equal(options.method, "POST");
          releaseAttempts++;
          if (releaseAttempts === 1) return new Response(null, { status: 503 });
          if (typeof options.body !== "string") throw new Error("Expected a JSON release body.");
          const body: unknown = JSON.parse(options.body);
          assert.ok(body && typeof body === "object");
          published = { ...body, targetOid: landing, prerelease: false, files: [] };
          return Response.json(published, { status: 201 });
        }
        default:
          throw new Error("Unexpected Source API request.");
      }
    });
    const env = {
      ROLLING_RELEASE_ROOT: root,
      ROLLING_RELEASE_PRODUCER_SHA: baseline,
      ROLLING_RELEASE_SOURCE_PROTECTED_JOB: "true",
      ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "protected",
      ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/main",
      ROLLING_RELEASE_SOURCE_CONTEXT_HEAD: landing,
      ROLLING_RELEASE_SOURCE_CONTEXT_EVENT: "push",
      ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE: source,
      ROLLING_RELEASE_SOURCE_CONTEXT_FORGE: forge,
      ROLLING_RELEASE_SOURCE_OCI_REPOSITORY: destination,
      ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: authority,
      TSS_FORGE_URL: forge,
      TSS_REPO: repository,
      TSS_TOKEN: "fixture",
      TANSTACK_SOURCE_JOB_ID: "fixture",
      TANSTACK_SOURCE_SHA: landing,
    };
    t.mock.method(console, "log", () => {});
    await assert.rejects(
      run("source-protected-publish", readRefs, {
        ...env,
        ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: "",
      }),
      /requires an explicit registry repository and authorization/u,
    );
    assert.equal(registryWrites, 0);
    await assert.rejects(run("source-protected-publish", readRefs, env), /HTTP 503/u);
    assert.ok(registryWrites > 0);
    const registry = sourceRegistry({
      repository,
      landing,
      tag,
      destination,
      authorization: authority,
    });
    const digest = await registry.existing();
    assert.ok(digest);
    const writeCount = registryWrites;
    await run("source-protected-publish", readRefs, env);
    await run("source-protected-publish", readRefs, env);
    assert.equal(registryWrites, writeCount);
    assert.equal(releaseAttempts, 2);
    assert.equal(
      (published as Record<string, unknown> | null)?.body,
      plan.review.markdown + "\nOCI image: " + registry.image + "@" + digest + "\n",
    );

    const conflict = sourceRegistry({
      repository,
      landing: baseline,
      tag,
      destination,
      authorization: authority,
    });
    await assert.rejects(
      conflict.publish(
        async () => assert.fail("conflict built an image"),
        async () => assert.fail("conflict wrote"),
      ),
      /Conflicting image source, revision, version or platform/u,
    );
    assert.equal(registryWrites, writeCount);
    assert.equal(await registry.existing(), digest);

    assert.match(authority, /^Basic /u);
    const credentials = Buffer.from(authority.slice(6), "base64").toString("utf8");
    const separator = credentials.indexOf(":");
    assert.ok(separator > 0);
    execFileSync(
      "docker",
      [
        "--config",
        docker,
        "login",
        new URL(destination).host,
        "-u",
        credentials.slice(0, separator),
        "--password-stdin",
      ],
      { input: credentials.slice(separator + 1), stdio: "pipe" },
    );
    const ref = registry.image + "@" + digest;
    t.after(() => {
      execFileSync("docker", ["image", "rm", ref], { stdio: "pipe" });
    });
    execFileSync("docker", ["--config", docker, "pull", "--platform", "linux/amd64", ref], {
      stdio: "pipe",
    });
    const image = JSON.parse(
      execFileSync("docker", ["image", "inspect", ref], { encoding: "utf8" }),
    )[0];
    assert.ok(image.RepoDigests.includes(ref));
    assert.equal(image.Config.Labels["org.opencontainers.image.revision"], landing);
    assert.equal(image.Config.Labels["org.opencontainers.image.version"], plan.review.version);
    assert.equal(
      image.Config.Labels["org.opencontainers.image.source"],
      "https://source.tanstack.com/@" + repository,
    );
    process.stdout.write(
      "Verified private OCI digest " + digest + " for landing " + landing + "\n",
    );
  },
);
