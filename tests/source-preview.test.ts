import {
  createNativeProposal,
  preparePilotCommit,
  pushNewSourceProposal,
} from "../src/source/proposal.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { run } from "../src/cli.ts";
import { git } from "../src/controller/local.ts";
import { readReleaseConfig } from "../src/controller/config.ts";
import { serializeReview } from "../src/controller/review.ts";
import { planSource, previewSource, sourceChanges } from "../src/source/preview.ts";
import { publishLandedSourcePilot } from "../src/source/publish.ts";
import {
  planFromSource,
  type sourceRefs,
  verifySourceLanding,
  verifySourceTags,
} from "../src/source/lifecycle.ts";
import { mergedPull, selfRepository, SourceReader } from "../src/source/remote.ts";
import { selfPullNumbers } from "../src/source/self-consumer.ts";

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
  await assert.rejects(
    sourceChanges({ root, repository, baseline: source, source, rows: [pull] }),
    /exactly/u,
  );
  assert.equal(await git(root, "status", "--porcelain"), "");

  const deletedHead = "f".repeat(40);
  const immutableTree = (await git(root, "rev-parse", source + "^{tree}")).trim();
  const squashedPull = { ...pull, head: deletedHead };
  await assert.rejects(preview([squashedPull]));
  assert.deepEqual(
    await sourceChanges({
      root,
      repository,
      baseline,
      source,
      rows: [squashedPull],
      readSquashedHeadTree: async (oid) => {
        assert.equal(oid, deletedHead);
        return immutableTree;
      },
    }),
    result.changes,
  );
  await assert.rejects(
    sourceChanges({
      root,
      repository,
      baseline,
      source,
      rows: [squashedPull],
      readSquashedHeadTree: async () => baseline,
    }),
    /Source head tree differs/u,
  );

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
  const detail = {
    ...feature,
    base: "main",
    baseSha: baseline,
    head: pull.headRef,
    headSha: source,
    state: "merged",
    mergeCommitSha: source,
    mergedAt: 123,
  };
  async function discover(other?: object) {
    return selfPullNumbers(root, "", async (path) => {
      if (path === "/pulls?state=closed")
        return { items: [{ number: 8, base: "main", state: "merged" }], next: 8 };
      if (path === "/pulls/8") return { ...detail, number: 8, mergeCommitSha: baseline, ...other };
      if (path === "/pulls?state=closed&cursor=8")
        return { items: [{ number: 7, base: "main", state: "merged" }], next: null };
      assert.equal(path, "/pulls/7");
      return detail;
    });
  }
  assert.deepEqual(await discover(), [7]);
  await assert.rejects(discover({ mergeCommitSha: source }), /Ambiguous Source PR association/u);
  await assert.rejects(
    selfPullNumbers(root, "", async () => ({ items: [], next: null })),
    /Missing Source PR association/u,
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
  const requests: string[] = [];
  const readScopes = ["contents:read", "pulls:read"];
  const pilotScopes = [...readScopes, "contents:write", "pulls:create", "surfaces:write"];
  let grant = { actions: pilotScopes, repos: [repository], expiresAt: Date.now() + 3_600_000 };
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, "error");
    requests.push(options.method + " " + url);
    if (options.method === "POST")
      return Response.json({ ...grant, token: "offline-install-token" });
    return Response.json({
      ...pull,
      head: pull.headRef,
      headRepo: repository,
      baseSha: baseline,
      headSha: source,
      mergeCommitSha: source,
      mergedBy: "maintainer",
      mergedAt: 123,
      author: appAuthor,
    });
  });
  const output = t.mock.method(console, "log", (_line: string) => {});
  const env = {
    ROLLING_RELEASE_ROOT: root,
    ROLLING_RELEASE_PROVIDER: "source",
    ROLLING_RELEASE_PRODUCER_SHA: baseline,
    ROLLING_RELEASE_SOURCE_REPOSITORY: repository,
    ROLLING_RELEASE_SOURCE_INSTALLATION: "offline-install",
    ROLLING_RELEASE_SOURCE_APP_SECRET: "offline-app-secret",
    ROLLING_RELEASE_SOURCE_PULLS: "7",
  };
  const pilot = {
    ...env,
    ROLLING_RELEASE_SOURCE_MODE: "disposable-pilot",
    ROLLING_RELEASE_SOURCE_PILOT_REPOSITORY: repository,
    ROLLING_RELEASE_SOURCE_PILOT_INSTALLATION: "offline-install",
  };
  const readRefs = async () => new Map([["refs/heads/main", source]]);
  const mint = "POST https://source.tanstack.com/api/v1/app/installs/offline-install/token";
  await assert.rejects(run("source-preview", readRefs, env), /does not match/u);
  assert.deepEqual(requests.splice(0), [mint]);
  await assert.rejects(
    run("source-preview", readRefs, {
      ...pilot,
      ROLLING_RELEASE_SOURCE_PILOT_INSTALLATION: "unapproved",
    }),
    /approved repository and installation/u,
  );
  await assert.rejects(
    run("source-preview", readRefs, {
      ...pilot,
      ROLLING_RELEASE_SOURCE_PILOT_REPOSITORY: "other/widget",
    }),
    /approved repository and installation/u,
  );
  for (const command of ["propose", "promote", "publish", "source-propose", "source-retry"])
    await assert.rejects(
      run(command, readRefs, { ...pilot, ROLLING_RELEASE_PROVIDER: undefined }),
      /Source writes disabled/u,
    );
  assert.deepEqual(requests, []);
  for (const scope of [
    { actions: [...pilotScopes, "pulls:merge"] },
    { actions: [...pilotScopes.slice(0, -1), "contents:read"] },
    { actions: [...pilotScopes.slice(0, -1), "unknown:read"] },
    { actions: readScopes },
    { repos: ["all"] },
    { repos: [repository, "other/widget"] },
    { expiresAt: Date.now() - 1 },
    { expiresAt: Date.now() + 24 * 3_600_000 },
  ]) {
    const valid = grant;
    grant = { ...valid, ...scope };
    await assert.rejects(run("source-preview", readRefs, pilot), /does not match/u);
    assert.deepEqual(requests.splice(0), [mint]);
    grant = valid;
  }
  await run("source-preview", readRefs, pilot);
  assert.deepEqual(requests, [
    mint,
    "GET https://source.tanstack.com/api/v1/repos/acme/widget/pulls/7",
  ]);
  assert.equal(output.mock.callCount(), 1);
  const rendered = output.mock.calls[0]?.arguments[0];
  assert.equal(typeof rendered, "string");
  assert.match(rendered, /"writes":false/u);
  assert.doesNotMatch(rendered, /offline-(?:app-secret|install-token)/u);
  output.mock.restore();

  const title = "chore(release): prepare v" + native.review.version;
  const packed = await preparePilotCommit({
    root,
    source,
    title,
    files: native.files,
    includePack: true,
  });
  const replayed = await preparePilotCommit({ root, source, title, files: native.files });
  assert.equal(replayed.head, packed.head);
  assert.ok(packed.pack.byteLength > 0);
  assert.equal(replayed.pack.byteLength, 0);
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
  const sequence: string[] = [];
  const expected = { landing, tag: "v1.3.0", notes: native.review.markdown };
  let evidence = { ...expected, tagged: false, published: false };
  const inspect = async () => evidence;
  const createTag = async (tag: string, target: string) => {
    assert.equal(target, landing);
    sequence.push(tag);
    evidence = { ...evidence, tagged: true };
  };
  let fail = true;
  const createRelease = async (tag: string, notes: string) => {
    assert.equal(notes, expected.notes);
    if (fail) throw new Error("interrupted publication");
    sequence.push("publish:" + tag);
    evidence = { ...evidence, published: true };
  };
  const publish = () => publishLandedSourcePilot(expected, inspect, createTag, createRelease);
  await assert.rejects(
    publishLandedSourcePilot({ ...expected, landing: main }, inspect, createTag, createRelease),
    /exact landing/u,
  );
  assert.deepEqual(sequence, []);
  await assert.rejects(publish(), /interrupted publication/u);
  assert.deepEqual(sequence, ["v1.3.0"]);
  fail = false;
  assert.equal((await publish()).reused, false);
  assert.equal((await publish()).reused, true);
  assert.deepEqual(sequence, ["v1.3.0", "publish:v1.3.0"]);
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

void test("Source reconciles only a missing exact landing tag", () => {
  const old = "refs/tags/v0.1.0";
  const ref = "refs/tags/v0.2.0";
  const baseline = "a".repeat(40);
  const landing = "b".repeat(40);
  const annotated = "c".repeat(40);
  const expected = { tag: "v0.2.0", landing };
  const local = new Map([[old, baseline]]);
  const remote = new Map(local);
  verifySourceTags(local, remote, expected);
  remote.set(ref, landing);
  assert.throws(() => verifySourceTags(local, remote), /stable tags differ/u);
  verifySourceTags(local, remote, expected);
  remote.set(ref, annotated);
  assert.throws(() => verifySourceTags(local, remote, expected), /stable tags differ/u);
  remote.set(ref + "^{}", landing);
  verifySourceTags(local, remote, expected);
  assert.throws(
    () => verifySourceTags(new Map([...local, [ref, landing]]), remote, expected),
    /stable tags differ/u,
  );
  verifySourceTags(new Map([...local, [ref, annotated]]), remote, expected);
  remote.set(old, landing);
  assert.throws(
    () => verifySourceTags(local, remote, expected),
    /stable tags differ at refs\/tags\/v0\.1\.0/u,
  );
});

void test("the protected CLI publishes exact Source landings without PR access", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "source-protected-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.name", "Pilot maintainer");
  await git(root, "config", "user.email", "maintainer@example.invalid");
  const commit = async (title: string) => {
    await git(root, "add", ".");
    await git(root, "-c", "commit.gpgsign=false", "commit", "-m", title);
    return (await git(root, "rev-parse", "HEAD")).trim();
  };
  await mkdir(join(root, ".rolling-release"));
  await writeFile(join(root, ".rolling-release/config.json"), '{"publishImage":false}\n');
  await writeFile(join(root, "package.json"), '{"name":"pilot","version":"0.1.0"}\n');
  const baseline = await commit("initial published version");
  await git(root, "tag", "v0.1.0");
  await writeFile(join(root, "feature.txt"), "feature\n");
  const source = await commit("feat: add pilot feature");
  const repo = "lhajoosten/source-app-pilot";
  const plan = await planSource({
    root,
    repository: repo,
    producer: baseline,
    source,
    baseline,
    previousVersion: "0.1.0",
    changes: [
      { number: 1, title: "feat: add pilot feature", author: "maintainer", requiredAction: null },
    ],
    config: await readReleaseConfig(root, source),
    provider: "source",
  });
  if (plan.kind !== "release") throw new Error("Expected release fixture");
  const tag = "v" + plan.review.version;
  const title = "chore(release): prepare " + tag;
  for (const [path, bytes] of plan.files) await writeFile(join(root, path), bytes);
  const landing = await commit(title);

  const forge = "http://forge.fixture.invalid/api/v1";
  const origin = "http://git.fixture.invalid/@" + repo + ".git";
  await git(root, "remote", "add", "origin", origin);
  const env = {
    ROLLING_RELEASE_ROOT: root,
    ROLLING_RELEASE_PRODUCER_SHA: baseline,
    ROLLING_RELEASE_SOURCE_PROTECTED_JOB: "true",
    ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "protected",
    ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/main",
    ROLLING_RELEASE_SOURCE_CONTEXT_HEAD: landing,
    ROLLING_RELEASE_SOURCE_CONTEXT_EVENT: "push",
    ROLLING_RELEASE_SOURCE_CONTEXT_FORGE: forge,
    TSS_FORGE_URL: forge,
    TSS_REPO: repo,
    TSS_TOKEN: "fixture",
    TANSTACK_SOURCE_JOB_ID: "job",
    TANSTACK_SOURCE_SHA: landing,
    ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE: source,
  };
  const local = new Map([["refs/tags/v0.1.0", baseline]]);
  const refs = new Map([...local, ["refs/heads/main", landing]]);
  const readRefs: typeof sourceRefs = async (
    location,
    remote,
    checkTags,
    protectedOrigin,
    expectedTag,
  ) => {
    assert.equal(location, root);
    assert.equal(remote.repository, repo);
    assert.equal(protectedOrigin, origin);
    assert.equal(checkTags, true);
    verifySourceTags(local, refs, expectedTag);
    return refs;
  };
  let requirePull = true;
  const forLanding = (head: string, base: string) => ({
    ...env,
    TANSTACK_SOURCE_SHA: head,
    ROLLING_RELEASE_SOURCE_CONTEXT_HEAD: head,
    ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE: base,
  });
  let published: Record<string, unknown> | null = null;
  let notesConflict = false;
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    const prefix = forge + "/repos/" + repo;
    assert.ok(url.startsWith(prefix));
    assert.equal(request.redirect, "error");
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
            requirePull,
            requireUpToDate: true,
            requireLinearHistory: true,
            requiredApprovals: 1,
          },
        ]);
      case "/tag-rules":
        return Response.json([{ pattern: "v*" }]);
      case "/releases/tags/" + tag:
        return published
          ? Response.json(notesConflict ? { ...published, body: "conflicting notes" } : published)
          : new Response(null, { status: 404 });
      case "/releases": {
        assert.equal(request.method, "POST");
        assert.equal(
          request.body,
          JSON.stringify({ tag, name: tag, body: plan.review.markdown, draft: false }),
        );
        writes++;
        published = {
          tag,
          name: tag,
          body: plan.review.markdown,
          draft: false,
          prerelease: false,
          files: [],
          targetOid: landing,
        };
        return Response.json(published, { status: 201 });
      }
      default:
        throw new Error("unexpected Source request");
    }
  });
  const output = t.mock.method(console, "log", () => {});
  await assert.rejects(
    run("source-protected-preflight", readRefs, {
      ...env,
      ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "trusted",
    }),
    /protected workflow context/u,
  );
  await assert.rejects(
    run("source-protected-preflight", readRefs, {
      ...env,
      ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE: baseline,
    }),
    /protected push base/u,
  );
  requirePull = false;
  await assert.rejects(
    run("source-protected-preflight", readRefs, env),
    /native main pull-request/u,
  );
  requirePull = true;
  await run("source-protected-preflight", readRefs, env);
  await assert.rejects(
    run("source-protected-publish", readRefs, {
      ...env,
      ROLLING_RELEASE_SOURCE_CONTEXT_EVENT: "manual",
      ROLLING_RELEASE_SOURCE_RETRY_LANDING: landing,
    }),
    /manual recovery is limited/u,
  );
  await assert.rejects(
    run("source-protected-publish", readRefs, {
      ...env,
      ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/release/next",
    }),
    /Source protected main ref/u,
  );
  assert.equal(writes, 0);

  const reuseOnly = { ...env, ROLLING_RELEASE_SOURCE_REQUIRE_EXISTING: "true" };
  await assert.rejects(
    run("source-protected-publish", readRefs, reuseOnly),
    /requires the matching tag and published release/u,
  );

  // Model a protected run that tagged successfully and stopped before publication.
  // The checkout still has no local tag for the current release.
  refs.set("refs/tags/" + tag, source);
  await assert.rejects(run("source-protected-publish", readRefs, env), /stable tags differ/u);
  refs.set("refs/tags/" + tag, landing);
  await assert.rejects(
    run("source-protected-publish", readRefs, reuseOnly),
    /requires the matching tag and published release/u,
  );
  await run("source-protected-publish", readRefs, env);
  await run("source-protected-publish", readRefs, reuseOnly);
  await run("source-protected-publish", readRefs, env);
  assert.deepEqual(output.mock.calls.at(-1)?.arguments, [
    JSON.stringify({ kind: "published", tag, landing, reused: true }),
  ]);
  assert.equal(writes, 1);
  notesConflict = true;
  await assert.rejects(run("source-protected-publish", readRefs, reuseOnly), /release conflicts/u);
  notesConflict = false;

  await writeFile(join(root, "later.txt"), "ordinary merged change\n");
  const unrelated = await commit("docs: unrelated merge");
  await run("source-protected-publish", readRefs, forLanding(unrelated, landing));
  assert.deepEqual(output.mock.calls.at(-1)?.arguments, ['{"kind":"no-release"}']);

  const record = ".rolling-release/review.json";
  await writeFile(join(root, record), serializeReview({ ...plan.review, version: "9.9.9" }));
  const stale = await commit("replay stale release record");
  await assert.rejects(
    run("source-protected-publish", readRefs, forLanding(stale, unrelated)),
    /does not match the captured Source boundary/u,
  );

  await git(root, "switch", "--detach", source);
  for (const [path, bytes] of plan.files) await writeFile(join(root, path), bytes);
  await writeFile(join(root, "unexpected.txt"), "not generated\n");
  const altered = await commit(title);
  await assert.rejects(
    run("source-protected-publish", readRefs, forLanding(altered, source)),
    /Unexpected generated file set/u,
  );
  assert.equal(writes, 1);
});

void test("native history accepts an exact two-parent PR and rejects same-tree substitutions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "source-merge-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "user.email", "fixture@example.invalid");
  await git(root, "config", "commit.gpgsign", "false");
  await git(root, "commit", "--allow-empty", "-m", "baseline");
  const baseline = (await git(root, "rev-parse", "HEAD")).trim();
  await git(root, "switch", "-c", "feature");
  await git(root, "commit", "--allow-empty", "-m", "side history");
  await writeFile(join(root, "feature"), "data");
  await git(root, "add", "feature");
  await git(root, "commit", "-m", "feat: native feature");
  const head = (await git(root, "rev-parse", "HEAD")).trim();
  const tree = (await git(root, "rev-parse", "HEAD^{tree}")).trim();
  const alternate = (
    await git(root, "commit-tree", tree, "-p", baseline, "-m", "alternate")
  ).trim();
  await git(root, "switch", "main");
  await git(root, "merge", "--no-ff", "-m", "Merge pull request #1 from feature", "feature");
  const landing = (await git(root, "rev-parse", "HEAD")).trim();
  const pull = {
    repository: selfRepository,
    base: "main",
    state: "merged",
    headRef: "feature",
    number: 1,
    title: "feat: native feature",
    body: "",
    author: "alice",
    parent: baseline,
    head,
    landing,
  };
  assert.deepEqual(
    (
      await sourceChanges({
        root,
        repository: selfRepository,
        baseline,
        source: landing,
        rows: [pull],
      })
    ).map(({ number }) => number),
    [1],
  );
  await assert.rejects(
    sourceChanges({
      root,
      repository: selfRepository,
      baseline,
      source: landing,
      rows: [{ ...pull, head: alternate }],
    }),
    /inconsistent Source parent/u,
  );
  await assert.rejects(
    sourceChanges({
      root,
      repository: selfRepository,
      baseline,
      source: landing,
      rows: [pull, { ...pull, number: 2 }],
    }),
    /Ambiguous Source PR association/u,
  );
});

void test("public self-consumer preview never mints a token or creates a proposal", async () => {
  let reads = 0;
  const requester: typeof fetch = async (url, spec) => {
    reads++;
    assert.equal(url, "https://source.tanstack.com/api/v1/repos/" + selfRepository + "/pulls/1");
    assert.equal(spec?.method, "GET");
    assert.equal(new Headers(spec?.headers).has("Authorization"), false);
    assert.equal(spec?.redirect, "error");
    return new Response(null, { status: 404 });
  };
  const options = { request: requester, selfConsumer: true as const };
  assert.throws(
    () => new SourceReader("other/repo", "", "", options),
    /exact provider repository/u,
  );
  const reader = new SourceReader(selfRepository, "unused", "unused", options);
  await assert.rejects(reader.pull(1), /Source request failed \(404\)/u);
  await assert.rejects(
    reader.pilotProposal(
      {
        source: "a".repeat(40),
        head: "b".repeat(40),
        title: "chore(release): prepare v1.3.0",
        notes: "",
        pack: new ArrayBuffer(0),
      },
      async () => assert.fail("must not touch refs"),
    ),
    /proposal writes disabled/u,
  );
  assert.equal(reads, 1);
});

void test("the native proposal push cannot fast-forward an existing release/next", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "source-push-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bare = join(root, "origin.git");
  await git(root, "init", "-b", "main");
  await git(root, "init", "--bare", bare);
  await git(root, "remote", "add", "origin", bare);
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "user.email", "fixture@example.invalid");
  await git(root, "config", "commit.gpgsign", "false");
  await git(root, "commit", "--allow-empty", "-m", "baseline");
  const base = (await git(root, "rev-parse", "HEAD")).trim();
  await git(root, "push", "origin", "HEAD:refs/heads/main");
  await git(root, "commit", "--allow-empty", "-m", "release proposal");
  const head = (await git(root, "rev-parse", "HEAD")).trim();
  const proposal = "refs/heads/release/next";
  await pushNewSourceProposal(root, head);
  assert.equal((await git(bare, "rev-parse", proposal)).trim(), head);
  await git(bare, "update-ref", proposal, base, head);
  await assert.rejects(pushNewSourceProposal(root, head), /Cannot create the absent Source/u);
  assert.equal((await git(bare, "rev-parse", proposal)).trim(), base);
  const stale = "f".repeat(40);
  await assert.rejects(pushNewSourceProposal(root, head, stale), /compare and fast-forward/u);
  assert.equal((await git(bare, "rev-parse", proposal)).trim(), base);
  await pushNewSourceProposal(root, head, base);
  assert.equal((await git(bare, "rev-parse", proposal)).trim(), head);
  await assert.rejects(pushNewSourceProposal(root, base, head), /compare and fast-forward/u);
  assert.equal((await git(bare, "rev-parse", proposal)).trim(), head);
});

void test("native draft confirmation uses the created number even when the filtered list lags", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "source-draft-confirmation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "user.email", "fixture@example.invalid");
  await git(root, "config", "commit.gpgsign", "false");
  await writeFile(join(root, "package.json"), '{"name":"widget","version":"1.2.0"}\n');
  await writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## v1.2.0\n");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "baseline");
  const baseline = (await git(root, "rev-parse", "HEAD")).trim();
  await git(root, "tag", "v1.2.0");
  await git(root, "commit", "--allow-empty", "-m", "feat: native feature");
  const source = (await git(root, "rev-parse", "HEAD")).trim();

  let listHasDraft = false;
  let advanced = "";
  let detailReads = 0;
  let created = 0;
  let detail: Record<string, unknown> = {};
  const visibility: typeof fetch = async (url, options) => {
    assert.equal(options?.method, "GET");
    assert.equal(new Headers(options?.headers).has("Authorization"), false);
    const pulls = "https://source.tanstack.com/api/v1/repos/" + selfRepository + "/pulls";
    if (url === pulls + "/8" && advanced) {
      return Response.json({
        number: 8,
        state: "merged",
        base: "main",
        baseSha: source,
        headSha: advanced,
        mergeCommitSha: advanced,
        mergedBy: "maintainer",
        mergedAt: 124,
        title: "fix: newer landing",
        body: "",
        head: "fix",
        author: "alice",
      });
    }
    if (url === pulls + "/7") {
      return Response.json({
        number: 7,
        state: "merged",
        base: "main",
        baseSha: baseline,
        headSha: source,
        mergeCommitSha: source,
        mergedBy: "maintainer",
        mergedAt: 123,
        title: "feat: native feature",
        body: "",
        head: "feature",
        author: "alice",
      });
    }
    if (url === pulls + "?state=open&head=release%2Fnext") {
      return Response.json({ items: listHasDraft ? [{ number: 254 }] : [], next: null });
    }
    assert.equal(url, pulls + "/254");
    assert.equal(created, 1);
    if (++detailReads === 1) return new Response(null, { status: 404 });
    return Response.json(detail);
  };
  const remote = new SourceReader(selfRepository, "", "", {
    selfConsumer: true,
    request: visibility,
  });
  const plan = await planFromSource(root, remote, source, source, [7]);
  assert.equal(plan.kind, "release");
  if (plan.kind !== "release") throw new Error("Expected release");
  const title = "chore(release): prepare v1.3.0";
  const body = plan.review.markdown;
  const { head } = await preparePilotCommit({
    root,
    source,
    title,
    files: plan.files,
    includePack: false,
    author: "Rolling Release CI",
  });
  detail = {
    number: 254,
    author: "tanstack-source",
    state: "open",
    draft: true,
    headRepo: selfRepository,
    base: "main",
    head: "release/next",
    baseSha: source,
    headSha: head,
    title,
    body,
  };
  // Model a verified branch already present after a previous partial run.
  const refs = new Map([
    ["refs/heads/main", source],
    ["refs/heads/release/next", head],
  ]);
  const job = {
    createDraft: async (sentTitle: string, sentBody: string) => {
      assert.equal(++created, 1);
      assert.deepEqual([sentTitle, sentBody], [title, body]);
      return { number: 254 };
    },
  };
  const write = () =>
    createNativeProposal({
      root,
      remote,
      job,
      source,
      numbers: [7],
      readRefs: async () => refs,
      origin: "",
    });
  assert.deepEqual(await write(), {
    number: 254,
    draft: true,
    head,
    version: "1.3.0",
    created: true,
  });
  assert.equal(detailReads, 2);
  listHasDraft = true;
  detail.draft = false;
  assert.deepEqual(await write(), {
    number: 254,
    draft: false,
    head,
    version: "1.3.0",
    created: false,
  });
  detail.headSha = baseline;
  await assert.rejects(write(), /Open Source proposal differs from the exact plan/u);
  await git(root, "commit", "--allow-empty", "-m", "fix: newer landing");
  advanced = (await git(root, "rev-parse", "HEAD")).trim();
  const next = await planFromSource(root, remote, advanced, advanced, [7, 8]);
  if (next.kind !== "release") throw new Error("Expected refreshed release");
  const canonical = await preparePilotCommit({
    root,
    source: advanced,
    title,
    files: next.files,
    includePack: false,
    author: "Rolling Release CI",
  });
  const refresh = async (tree: string, first: string, second: string) =>
    (
      await git(root, "commit-tree", tree + "^{tree}", "-p", first, "-p", second, "-m", title)
    ).trim();
  const updated = await refresh(canonical.head, advanced, head);
  refs.set("refs/heads/main", advanced);
  detail.baseSha = advanced;
  const setHead = (value: string) => {
    detail.headSha = value;
    refs.set("refs/heads/release/next", value);
  };
  setHead(updated);
  const retry = () =>
    createNativeProposal({
      root,
      remote,
      job,
      source: advanced,
      numbers: [7, 8],
      readRefs: async () => refs,
      origin: "",
    });
  await assert.rejects(retry(), /Open Source proposal differs/u);
  detail.body = next.review.markdown;
  const expected = { number: 254, draft: false, head: updated, version: "1.3.0", created: false };
  assert.deepEqual(await retry(), expected);
  assert.deepEqual(await retry(), expected);
  detail.author = "unrelated";
  await assert.rejects(retry(), /Open Source proposal differs/u);
  detail.author = "tanstack-source";
  setHead(await refresh(canonical.head, head, advanced));
  await assert.rejects(retry(), /Source refresh differs/u);
  setHead(await refresh(canonical.head, advanced, source));
  await assert.rejects(retry(), /earlier proposal base/u);
  const altered = new Map(next.files);
  altered.set(
    ".rolling-release/review.json",
    serializeReview({ ...next.review, producer: source }),
  );
  const tampered = await preparePilotCommit({ root, source: advanced, title, files: altered });
  setHead(await refresh(tampered.head, advanced, head));
  await assert.rejects(retry(), /Source refresh differs/u);
  setHead(updated);
  let reads = 0;
  await assert.rejects(
    createNativeProposal({
      root,
      remote,
      job,
      source: advanced,
      numbers: [7, 8],
      readRefs: async () => {
        if (++reads === 2) refs.set("refs/heads/main", source);
        return refs;
      },
      origin: "",
    }),
    /conflicts with the expected plan/u,
  );
  assert.equal(created, 1);
});

void test("public Source commit detail must name the exact requested head and tree", async () => {
  const head = "a".repeat(40);
  const tree = "b".repeat(40);
  let commit = { sha: head, tree };
  const remote = new SourceReader(selfRepository, "", "", {
    selfConsumer: true,
    request: async (url, options) => {
      assert.equal(
        url,
        "https://source.tanstack.com/api/v1/repos/" + selfRepository + "/commits/" + head,
      );
      assert.equal(options?.method, "GET");
      assert.equal(options?.redirect, "error");
      assert.equal(new Headers(options?.headers).has("Authorization"), false);
      return Response.json(commit);
    },
  });
  assert.equal(await remote.selfCommitTree(head), tree);
  commit = { sha: tree, tree };
  await assert.rejects(remote.selfCommitTree(head), /exact PR head tree/u);
  commit = { sha: head, tree: "not-an-object-id" };
  await assert.rejects(remote.selfCommitTree(head), /exact PR head tree/u);
});

void test("private pilot verifies deleted squash heads against the full landing and regenerated files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "source-squash-"));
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
      "fixture",
    );
    return (await git(root, "rev-parse", "HEAD")).trim();
  }
  await writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## v1.2.3\n\nOriginal.\n");
  await writeFile(join(root, "package.json"), '{"name":"widget","version":"1.2.3"}\n');
  const baseline = await commit();
  await git(root, "tag", "v1.2.3");
  await writeFile(join(root, "feature.txt"), "feature\n");
  const source = await commit();
  const repository = "lhajoosten/source-app-pilot";
  const feature = {
    headRepository: repository,
    number: 7,
    headRef: "feat/widget",
    title: "feat(widget): add export",
    author: "alice",
    mergedBy: "maintainer",
    body: "",
    parent: baseline,
    head: "a".repeat(40),
    landing: source,
  };
  const tree = async (commitId: string) =>
    (await git(root, "rev-parse", commitId + "^{tree}")).trim();
  const trees = new Map([[feature.head, await tree(source)]]);
  let proposal = feature;
  const remote = {
    repository,
    pull: async (n: number) => (n === 7 ? feature : proposal),
    release: async () => null,
    pilotCommitTree: async (head: string) => {
      const result = trees.get(head);
      assert.ok(result);
      return result;
    },
  };
  const plan = await planFromSource(root, remote, baseline, source, [7]);
  if (plan.kind !== "release") throw new Error("Expected a release");
  await mkdir(join(root, ".rolling-release"));
  for (const [file, bytes] of plan.files) await writeFile(join(root, file), bytes);
  const landing = await commit();
  proposal = {
    ...feature,
    number: 8,
    author: "rolling-release[app]",
    headRef: "release/pilot-" + source,
    title: "chore(release): prepare v1.3.0",
    body: plan.review.markdown,
    parent: source,
    head: "b".repeat(40),
    landing,
  };
  const check = () =>
    verifySourceLanding(root, remote, new Map([["refs/heads/main", proposal.landing]]), {
      producer: baseline,
      proposal: 8,
      bot: proposal.author,
      landing: proposal.landing,
      numbers: [7],
    });
  trees.set(proposal.head, await tree(landing));
  assert.equal((await check()).landing, landing);
  trees.set(proposal.head, await tree(source));
  await assert.rejects(check(), /exact landing/u);
  trees.set(proposal.head, await tree(landing));
  trees.set(feature.head, await tree(baseline));
  await assert.rejects(check(), /Source head tree differs/u);
  trees.set(feature.head, await tree(source));
  await writeFile(join(root, ".rolling-release/review.json"), "{}\n");
  await git(root, "add", ".");
  const forged = (
    await git(
      root,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit-tree",
      (await git(root, "write-tree")).trim(),
      "-p",
      source,
      "-m",
      "forged",
    )
  ).trim();
  proposal = { ...proposal, landing: forged };
  trees.set(proposal.head, await tree(forged));
  await assert.rejects(check(), /generated|proposal|tree|review/iu);
});

void test("an updated Source squash needs independent proof of the actual parent and exact tree", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "source-updated-squash-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await git(root, "init", "-b", "main");
  await git(root, "config", "user.name", "Fixture");
  await git(root, "config", "user.email", "fixture@example.invalid");
  await git(root, "config", "commit.gpgsign", "false");
  async function commit(subject: string) {
    await git(root, "add", ".");
    await git(root, "commit", "--allow-empty", "-m", subject);
    return (await git(root, "rev-parse", "HEAD")).trim();
  }
  const recorded = await commit("old comparison base");
  const baseline = await commit("actual parent");
  await writeFile(join(root, "feature"), "reviewed bytes");
  const source = await commit("custom squash title");
  const tree = (await git(root, "rev-parse", source + "^{tree}")).trim();
  const head = (
    await git(root, "commit-tree", tree, "-p", recorded, "-p", baseline, "-m", "synced topic")
  ).trim();
  const repository = "lhajoosten/rolling-release";
  const pull = {
    repository,
    headRepository: repository,
    headRef: "feature",
    base: "main",
    state: "merged",
    number: 275,
    title: "feat(core): add feature",
    body: "",
    author: "fixture",
    landing: source,
    parent: recorded,
    head,
  };
  const proof = async (oid: string) => {
    assert.equal(oid, head);
    return { parents: [recorded, baseline], tree };
  };
  const args = { root, repository, baseline, source, rows: [pull] };
  assert.deepEqual(
    (await sourceChanges({ ...args, readNativeSourceHead: proof })).map((change) => change.number),
    [275],
  );
  await assert.rejects(sourceChanges(args), /migration blocker for PR #275/u);
  for (const edit of [{ parents: [recorded] }, { tree: recorded }]) {
    await assert.rejects(
      sourceChanges({
        ...args,
        readNativeSourceHead: async (oid) => ({ ...(await proof(oid)), ...edit }),
      }),
      /updated squash/u,
    );
  }
  await assert.rejects(
    sourceChanges({
      ...args,
      rows: [{ ...pull, headRepository: "other/repo" }],
      readNativeSourceHead: proof,
    }),
    /migration blocker/u,
  );
  await assert.rejects(
    sourceChanges({ ...args, rows: [{ ...pull, parent: head }], readNativeSourceHead: proof }),
    /migration blocker/u,
  );
});
