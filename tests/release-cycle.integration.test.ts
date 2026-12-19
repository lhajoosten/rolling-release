import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { run } from "../src/cli.ts";
import { object, Remote } from "../src/controller/remote.ts";
import { verifyBackfillLanding } from "../src/controller/cycle.ts";

const hash = (s: string) => "sha256:" + createHash("sha256").update(s).digest("hex");

const response = (v: unknown) =>
  v === undefined ? Response.json({}, { status: 404 }) : Response.json(v);

function objectAssignHead(pull: Record<string, unknown>, sha: string) {
  pull.head = { ...object(pull.head), sha };
}

for (const [objectFormat, imageEnabled, requestMajor] of [
  ["sha1", true],
  ["sha1", false],
  ["sha256", true],
  ["sha256", false],
  ["sha1", false, true],
] as const) {
  const scenario = requestMajor
    ? "reviewed targetMajor creates and replays a maintenance-only proposal"
    : `${objectFormat} consumer release cycle recovers publication with image enabled: ${imageEnabled}`;
  void test(scenario, async (t) => {
    const root = mkdtempSync(join(tmpdir(), "release-cycle-"));
    const event = join(root, "event");
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const repository = "acme/widget",
      bot = "release-app[bot]";
    const variables = {
      GITHUB_TOKEN: "synthetic",
      GITHUB_REPOSITORY: repository,
      GITHUB_REPOSITORY_ID: "1",
      ROLLING_RELEASE_ROOT: root,
      ROLLING_RELEASE_PRODUCER_SHA: "f".repeat(40),
      ROLLING_RELEASE_BOT: bot,
      GITHUB_ACTOR: "fixture",
      GHCR_TOKEN: "synthetic",
      GITHUB_EVENT_PATH: event,
      ROLLING_RELEASE_START_SHA: "",
      ROLLING_RELEASE_RECOVERY: "",
      ROLLING_RELEASE_IMAGE_ENABLED: String(imageEnabled),
      ROLLING_RELEASE_RETRY_PR: "",
      GITHUB_EVENT_NAME: objectFormat === "sha256" ? "push" : "pull_request_target",
      GITHUB_REF: "refs/heads/main",
      GITHUB_REF_PROTECTED: "true",
      GITHUB_SHA: "",
    };
    for (const [key, value] of Object.entries(variables)) {
      const previous = process.env[key];
      process.env[key] = value;
      t.after(() => {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      });
    }
    const git = (args: string[], input?: string | Buffer, index?: string) =>
      execFileSync("git", ["-C", root, ...args], {
        encoding: "utf8",
        input,
        env: { ...process.env, ...(index ? { GIT_INDEX_FILE: index } : {}) },
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
    git(["init", "-q", "--object-format=" + objectFormat, "-b", "main"]);
    git(["config", "user.name", "Fixture"]);
    git(["config", "user.email", "test@example.invalid"]);
    git(["commit", "--allow-empty", "-qm", "Start"]);
    const start = git(["rev-parse", "HEAD"]);
    const nested = objectFormat === "sha256";
    const cargo = nested ? "services/native/" : "";
    const node = nested ? "web/" : "";
    if (nested) {
      mkdirSync(join(root, cargo), { recursive: true });
      mkdirSync(join(root, node));
      mkdirSync(join(root, "api"));
      writeFileSync(
        join(root, "api/pyproject.toml"),
        '[project]\nname = "api"\nversion = "1.2.3"\n',
      );
      writeFileSync(
        join(root, "api/uv.lock"),
        'version = 1\n[[package]]\nname = "api"\nversion = "1.2.3"\nsource = { editable = "." }\n',
      );
      mkdirSync(join(root, ".rolling-release"));
      writeFileSync(
        join(root, ".rolling-release", "config.json"),
        JSON.stringify({
          startSha: start,
          publishImage: imageEnabled,
          versionDirectories: { node: "web", python: "api", cargo: "services/native" },
        }),
      );
      git(["add", ".rolling-release/config.json"]);
      process.env.ROLLING_RELEASE_IMAGE_ENABLED = "";
    } else {
      process.env.ROLLING_RELEASE_START_SHA = start;
    }
    const old = "# Changelog\n\n## v1.2.3\n\n- Previously released text.\n";
    writeFileSync(join(root, "CHANGELOG.md"), old);
    writeFileSync(
      join(root, cargo, "Cargo.toml"),
      '[workspace]\nmembers = ["crates/core"]\n[workspace.package]\nversion = "1.2.3"\n',
    );
    mkdirSync(join(root, cargo, "crates/core"), { recursive: true });
    writeFileSync(
      join(root, cargo, "crates/core/Cargo.toml"),
      '[package]\nname = "widget"\nversion.workspace = true\n',
    );
    writeFileSync(
      join(root, cargo, "Cargo.lock"),
      'version = 4\n\n[[package]]\nname = "widget"\nversion = "1.2.3"\n',
    );
    mkdirSync(join(root, node, "packages", "shared λ"), { recursive: true });
    writeFileSync(
      join(root, node, "package.json"),
      JSON.stringify({ name: "widget", version: "1.2.3", workspaces: ["packages/*"] }),
    );
    writeFileSync(
      join(root, node, "packages", "shared λ", "package.json"),
      JSON.stringify({ name: "shared", version: "1.2.3" }),
    );
    if (nested) git(["add", "CHANGELOG.md", "services", "web", "api"]);
    else
      git([
        "add",
        "CHANGELOG.md",
        "Cargo.toml",
        "Cargo.lock",
        "crates",
        "package.json",
        "packages",
      ]);
    git(["commit", "-qm", "Bootstrap"]);
    const base = git(["rev-parse", "HEAD"]);
    git(["tag", "v1.2.3", base]);
    const refs = new Map<string, string>([
      ["heads/main", base],
      ["tags/v1.2.3", base],
    ]);
    const prs = new Map<number, Record<string, unknown>>();
    const links = new Map<string, number[]>(),
      originals = new Map<number, string>();
    const localRepo = { id: 1, full_name: repository };
    const author = { id: 99, type: "Bot", login: bot };
    function register(
      number: number,
      landing: string,
      original: string,
      title: string,
      login: string,
      headRef: string,
      baseRef: string,
      baseSha: string,
      body = "",
    ) {
      const pull = {
        number,
        id: number + 200,
        state: "closed",
        merged: true,
        merged_at: "2026-01-01",
        updated_at: "2026-01-01",
        merge_commit_sha: landing,
        title,
        body,
        commits: 1,
        user: { id: number, login, type: "User" },
        base: { ref: baseRef, sha: baseSha, repo: localRepo },
        head: { ref: headRef, sha: original, repo: localRepo },
      };
      prs.set(number, pull);
      links.set(landing, [number]);
      originals.set(number, original);
    }
    register(40, base, base, "feat: bootstrap", "alice", "bootstrap", "main", start);
    let main = base;
    function land(
      number: number,
      title: string,
      login: string,
      headRef: string,
      baseRef: string,
      originalBase: string,
      action = "",
    ) {
      writeFileSync(join(root, "feature"), String(number));
      git(["add", "feature"]);
      const tree = git(["write-tree"]);
      const original = git(["commit-tree", tree, "-p", originalBase, "-m", title]);
      const landing = git(["commit-tree", tree, "-p", main, "-m", "squash " + number]);
      register(number, landing, original, title, login, headRef, baseRef, originalBase, action);
      main = landing;
      refs.set("heads/main", main);
      git(["reset", "--hard", main]);
      return original;
    }
    const writes: string[] = [];
    let release: Record<string, unknown> | null = null;
    let manual: Record<string, unknown> | undefined;
    let failProposalPatch = 0;
    let interruptCreation = false;
    let staleCreationRead = false;
    let unsignedHead = "";
    let commitVerified = true;
    let commitAuthor = author;
    let backfillHead = "";
    let failRelease = true,
      imageVersion = false;
    let landing = "";
    const priorFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input),
        method = init?.method ?? "GET";
      if (url.pathname === "/graphql") {
        if (typeof init?.body !== "string") throw new Error("Missing signature query");
        const body = object(JSON.parse(init.body));
        const queryVariables = object(body.variables);
        return Response.json({
          data: {
            repository: {
              nameWithOwner: repository,
              object: {
                oid: queryVariables.oid,
                signature: {
                  isValid: true,
                  wasSignedByGitHub: true,
                  signer: { login: "web-flow" },
                },
              },
            },
          },
        });
      }
      if (url.hostname === "ghcr.io") {
        if (url.pathname === "/token") return Response.json({ token: "fixture" });
        const config = JSON.stringify({
          os: "linux",
          architecture: "amd64",
          config: {
            Labels: {
              "org.opencontainers.image.source": "https://github.com/" + repository,
              "org.opencontainers.image.revision": landing,
              "org.opencontainers.image.version": "1.3.0",
            },
          },
        });
        const manifest = JSON.stringify({ schemaVersion: 2, config: { digest: hash(config) } });
        if (url.pathname.includes("/blobs/")) return new Response(config);
        if (method === "PUT") {
          imageVersion = true;
          writes.push("image");
          return new Response(null, {
            status: 201,
            headers: { "docker-content-digest": hash(manifest) },
          });
        }
        if (url.pathname.endsWith("/v1.3.0") && !imageVersion)
          return Response.json({ errors: [{ code: "MANIFEST_UNKNOWN" }] }, { status: 404 });
        return new Response(manifest, {
          headers: {
            "content-type": "application/vnd.oci.image.manifest.v1+json",
            "docker-content-digest": hash(manifest),
          },
        });
      }
      assert.equal(url.hostname, "api.github.com");
      const path = url.pathname.slice(("/repos/" + repository + "/").length);
      const data = typeof init?.body === "string" ? object(JSON.parse(init.body)) : {};
      if (method !== "GET") writes.push(method + " " + path);
      if (path.startsWith("git/ref/")) {
        if (staleCreationRead && path === "git/ref/heads/release/next" && refs.has(path.slice(8))) {
          staleCreationRead = false;
          return response(undefined);
        }
        const value = refs.get(path.slice(8));
        return response(value ? { object: { sha: value, type: "commit" } } : undefined);
      }
      if (path.startsWith("git/commits/")) {
        const sha = path.slice(12);
        return response({ sha, tree: { sha: git(["rev-parse", sha + "^{tree}"]) } });
      }
      if (path === "git/blobs")
        return response({
          sha: git(["hash-object", "-w", "--stdin"], Buffer.from(String(data.content), "base64")),
        });
      if (path === "git/trees") {
        const idx = join(root, ".git", "test-index");
        git(["read-tree", String(data.base_tree)], undefined, idx);
        assert.ok(Array.isArray(data.tree));
        for (const item of data.tree) {
          const row = object(item);
          git(
            [
              "update-index",
              "--add",
              "--cacheinfo",
              String(row.mode),
              String(row.sha),
              String(row.path),
            ],
            undefined,
            idx,
          );
        }
        return response({ sha: git(["write-tree"], undefined, idx) });
      }
      if (path === "git/commits") {
        assert.ok(Array.isArray(data.parents));
        return response({
          sha: git([
            "commit-tree",
            String(data.tree),
            ...data.parents.flatMap((p) => ["-p", String(p)]),
            "-m",
            String(data.message),
          ]),
        });
      }
      if (path === "git/refs" || path.startsWith("git/refs/")) {
        const key = path === "git/refs" ? String(data.ref).slice(5) : path.slice(9);
        if (path === "git/refs" && refs.has(key)) return Response.json({}, { status: 422 });
        if (method === "PATCH") assert.equal(data.force, false);
        refs.set(key, String(data.sha));
        git(["update-ref", "refs/" + key, String(data.sha)]);
        for (const pull of prs.values())
          if (pull.state === "open" && key === "heads/" + String(object(pull.head).ref))
            objectAssignHead(pull, String(data.sha));
        return response({ object: { sha: data.sha } });
      }
      if (path === "pulls" && method === "GET") {
        const state = url.searchParams.get("state"),
          head = url.searchParams.get("head")?.split(":")[1];
        return response(
          [...prs.values()]
            .filter((p) => p.state === state && object(p.head).ref === head)
            .toReversed(),
        );
      }
      if (path === "pulls") {
        if (interruptCreation) return Response.json({}, { status: 503 });
        const number = 100 + prs.size;
        const pull = {
          number,
          title: data.title,
          body: data.body,
          user: author,
          state: "open",
          merged: false,
          head: { sha: refs.get("heads/" + String(data.head)), ref: data.head, repo: localRepo },
          base: { ref: "main", repo: localRepo },
        };
        prs.set(number, pull);
        return response(pull);
      }
      if (/^pulls\/\d+$/u.test(path)) {
        const pull = prs.get(Number(path.split("/")[1]));
        if (pull && method === "PATCH") {
          if (failProposalPatch > 0 && --failProposalPatch === 0) {
            return Response.json({}, { status: 503 });
          }
          Object.assign(pull, data);
        }
        return response(pull);
      }
      if (path.startsWith("pulls/") && path.endsWith("/commits")) {
        const head = originals.get(Number(path.split("/")[1]));
        assert.ok(head);
        return response([
          {
            sha: head,
            commit: { message: git(["show", "-s", "--format=%B", head]) },
            parents: git(["show", "-s", "--format=%P", head])
              .split(" ")
              .filter(Boolean)
              .map((sha) => ({ sha })),
          },
        ]);
      }
      if (path.startsWith("commits/") && path.endsWith("/pulls"))
        return response((links.get(path.split("/")[1] ?? "") ?? []).map((n) => prs.get(n)));
      if (path.startsWith("commits/"))
        return response({
          sha: path.slice(8),
          author: path.slice(8) === backfillHead ? commitAuthor : author,
          committer: { id: 19864447, login: "web-flow", type: "User" },
          commit: {
            verification: {
              verified:
                path.slice(8) === backfillHead ? commitVerified : path.slice(8) !== unsignedHead,
              reason: "valid",
            },
          },
        });
      if (path === "releases" && method === "POST") {
        if (failRelease) {
          failRelease = false;
          return Response.json({}, { status: 503 });
        }
        release = data;
        return response(release);
      }
      if (path === "releases/tags/v1.3.1") return response(manual);
      if (path.startsWith("releases/tags/")) return response(release ?? undefined);
      throw new Error("Unexpected request " + method + " " + path);
    };
    t.after(() => {
      globalThis.fetch = priorFetch;
    });
    const trigger = (number: number) => {
      if (process.env.GITHUB_EVENT_NAME !== "push") {
        writeFileSync(event, JSON.stringify({ action: "closed", pull_request: { number } }));
        return;
      }
      const after = String(prs.get(number)?.merge_commit_sha);
      process.env.GITHUB_SHA = after;
      writeFileSync(
        event,
        JSON.stringify({
          ref: "refs/heads/main",
          after,
          created: false,
          deleted: false,
          forced: false,
        }),
      );
    };
    if (requestMajor) {
      const file = ".rolling-release/config.json";
      mkdirSync(join(root, ".rolling-release"));
      writeFileSync(join(root, file), JSON.stringify({ targetMajor: "2" }));
      git(["add", file]);
      land(41, "chore(release): configure major", "alice", "configure", "main", base);
      trigger(41);
      await assert.rejects(run("propose"), /targetMajor.*positive/u);
      assert.equal(writes.length, 0);
      writeFileSync(join(root, file), JSON.stringify({ targetMajor: 2 }));
      git(["add", file]);
      land(42, "chore(release): request major", "alice", "major", "main", main);
      trigger(42);
      await run("preview");
      assert.equal(writes.length, 0);
      await run("propose");
      const proposal = [...prs.values()].find((p) => p.state === "open");
      assert.equal(proposal?.title, "chore(release): prepare v2.0.0");
      const head = refs.get("heads/release/next");
      assert.ok(head);
      assert.equal(object(JSON.parse(git(["show", head + ":package.json"]))).version, "2.0.0");
      assert.equal(
        object(JSON.parse(git(["show", head + ":.rolling-release/review.json"]))).version,
        "2.0.0",
      );
      const count = writes.length;
      writeFileSync(join(root, file), "{}");
      await run("propose");
      assert.equal(writes.length, count);
      return;
    }
    const original = land(41, "feat(export): add CSV export", "alice", "export", "main", base);
    trigger(41);
    await run("preview");
    if (!imageEnabled) {
      const previousId = process.env.GITHUB_REPOSITORY_ID;
      process.env.GITHUB_REPOSITORY_ID = "1449550207";
      try {
        await assert.rejects(run("preview"), /provider must publish/u);
      } finally {
        if (previousId === undefined) delete process.env.GITHUB_REPOSITORY_ID;
        else process.env.GITHUB_REPOSITORY_ID = previousId;
      }
    }
    assert.equal(writes.length, 0);
    if (objectFormat === "sha1" && imageEnabled) {
      await t.test("retry opens the missing PR on the exact verified head", async () => {
        interruptCreation = true;
        await assert.rejects(run("propose"), /503/u);
        const orphan = refs.get("heads/release/next");
        assert.ok(orphan);
        const beforeRetry = writes.length;
        interruptCreation = false;
        unsignedHead = orphan;
        await assert.rejects(run("propose"), /trusted App/u);
        unsignedHead = "";
        const index = join(root, ".git", "edited-proposal");
        git(["read-tree", orphan], undefined, index);
        git(["update-index", "--force-remove", "CHANGELOG.md"], undefined, index);
        const tree = git(["write-tree"], undefined, index);
        const edited = git(["commit-tree", tree, "-p", main, "-m", "edit"]);
        refs.set("heads/release/next", edited);
        await assert.rejects(run("propose"), /Changed reviewed file: CHANGELOG\.md/u);
        refs.set("heads/release/next", orphan);
        await run("preview");
        assert.equal(writes.length, beforeRetry);
        await run("propose");
        assert.equal(refs.get("heads/release/next"), orphan);
        assert.deepEqual(writes.slice(beforeRetry), ["POST pulls"]);
      });
    } else {
      staleCreationRead = true;
    }
    await run("propose");
    const pr = [...prs.values()].find((p) => p.state === "open");
    assert.ok(pr);
    assert.equal([...prs.values()].filter((p) => p.state === "open").length, 1);
    const first = object(pr.head).sha;
    land(42, "feat(export): add column selection", "bob", "columns", "export", original);
    // Retry the original main event after its stacked continuation lands.
    failProposalPatch = 1;
    await assert.rejects(run("propose"), /503/u);
    const interrupted = String(object(pr.head).sha);
    assert.notEqual(interrupted, first);
    assert.equal(git(["rev-parse", interrupted + "^2"]), first);
    const beforeFix = main;
    land(
      43,
      "fix: retain export settings",
      "carol",
      "settings",
      "main",
      beforeFix,
      "Required action: Restart the export worker.",
    );
    trigger(43);
    const savedBody = pr.body;
    pr.body = "A maintainer edit";
    const beforeConflict = writes.length;
    await assert.rejects(run("propose"), /text differs/u);
    assert.equal(writes.length, beforeConflict);
    pr.body = savedBody;
    failProposalPatch = 2;
    await assert.rejects(run("propose"), /503/u);
    const priorBody = pr.body;
    const refreshed = String(object(pr.head).sha);
    assert.notEqual(refreshed, interrupted);
    await run("propose");
    assert.equal(object(pr.head).sha, refreshed);
    assert.equal([...prs.values()].filter((p) => p.state === "open").length, 1);
    const head = String(object(pr.head).sha);
    const updatedBody = pr.body;
    pr.body = priorBody;
    const commitsBeforeRepair = writes.filter((w) => w === "POST git/commits").length;
    await run("propose");
    assert.equal(pr.body, updatedBody);
    assert.equal(object(pr.head).sha, head);
    assert.equal(writes.filter((w) => w === "POST git/commits").length, commitsBeforeRepair);
    const n = writes.length;
    await run("propose");
    assert.equal(writes.length, n);
    const expected = readFileSync(new URL("./fixtures/release-golden.md", import.meta.url), "utf8");
    assert.equal(git(["show", head + ":CHANGELOG.md"]) + "\n", expected);
    for (const path of [
      node + "package.json",
      node + "packages/shared λ/package.json",
      cargo + "Cargo.toml",
      ...(nested ? ["api/pyproject.toml", "api/uv.lock"] : []),
    ])
      assert.match(git(["show", head + ":" + path]), /1\.3\.0/u, path);
    assert.match(git(["show", head + ":" + cargo + "Cargo.lock"]), /version = "1.3.0"/u);
    landing = git([
      "commit-tree",
      git(["rev-parse", head + "^{tree}"]),
      "-p",
      main,
      "-m",
      "merge release",
    ]);
    Object.assign(pr, {
      merged: true,
      state: "closed",
      merged_at: "2026-01-02",
      merge_commit_sha: landing,
    });
    links.set(landing, [Number(pr.number)]);
    const edited = prs.get(43);
    assert.ok(edited);
    edited.title = "renamed after review";
    edited.body = "Required action:\nRequired action: edited";
    main = landing;
    refs.set("heads/main", main);
    git(["reset", "--hard", main]);
    land(44, "docs: later change", "alice", "docs", "main", main);
    trigger(Number(pr.number));
    const normalLanding = pr.merge_commit_sha;
    pr.merge_commit_sha = main;
    await assert.rejects(run("promote"), /landing differs|Expected a merged PR for the push/u);
    pr.merge_commit_sha = normalLanding;
    refs.set("tags/v1.3.0", base);
    await assert.rejects(run("promote"), /Conflicting tag/u);
    refs.delete("tags/v1.3.0");
    await run("promote");
    assert.equal(refs.get("tags/v1.3.0"), landing);
    // Publication obeys the reviewed setting even if repository settings later change.
    process.env.ROLLING_RELEASE_IMAGE_ENABLED = String(!imageEnabled);
    await assert.rejects(run("publish"), /503/u);
    assert.equal(imageVersion, imageEnabled);
    // A manual retry selects the original merged proposal even after main advances.
    writeFileSync(event, JSON.stringify({}));
    process.env.GITHUB_EVENT_NAME = "workflow_dispatch";
    process.env.ROLLING_RELEASE_RETRY_PR = String(pr.number);
    process.env.GITHUB_REF = "refs/heads/other";
    await assert.rejects(run("publish"), /manual dispatch from main/u);
    process.env.GITHUB_REF = "refs/heads/main";
    process.env.ROLLING_RELEASE_RETRY_PR = "44";
    await assert.rejects(run("publish"), /merged release proposal/u);
    process.env.ROLLING_RELEASE_RETRY_PR = String(pr.number);
    refs.delete("tags/v1.3.0");
    await assert.rejects(run("promote"), /requires the existing release tag/u);
    refs.set("tags/v1.3.0", base);
    await assert.rejects(run("publish"), /Conflicting tag/u);
    refs.set("tags/v1.3.0", landing);
    await run("publish");
    await run("refresh");
    assert.equal(writes.filter((w) => w === "image").length, imageEnabled ? 1 : 0);
    assert.equal(object(release).body, pr.body);
    const published = object(release);
    const notesWithCrLf = String(published.body).replaceAll("\n", "\r\n");
    assert.notEqual(notesWithCrLf, published.body);
    // Editing a GitHub Release in the web UI can rewrite the line endings.
    release = { ...published, body: notesWithCrLf };
    const final = writes.length;
    process.env.ROLLING_RELEASE_RETRY_PR = "";
    process.env.GITHUB_EVENT_NAME = objectFormat === "sha256" ? "push" : "pull_request_target";
    trigger(Number(pr.number));
    await run("promote");
    await run("publish");
    assert.equal(writes.length, final);
    trigger(44);
    await run("propose");
    release = { ...published, body: notesWithCrLf + "Unreviewed change" };
    await assert.rejects(run("propose"), /Conflicting GitHub Release v1\.3\.0/u);
    release = { ...published, body: notesWithCrLf };
    assert.equal(writes.length, final);
    edited.title = "fix: retain export settings";
    edited.body = "Required action: Restart the export worker.";
    await run("backfill");
    const backfill = [...prs.values()].find(
      (p) => p.state === "open" && object(p.head).ref === "release/changelog-backfill",
    );
    assert.ok(backfill);
    const rebuild = String(object(backfill.head).sha);
    backfillHead = rebuild;
    assert.equal(git(["diff", "--name-only", main, rebuild]), "CHANGELOG.md");
    const notes = git(["show", rebuild + ":CHANGELOG.md"]);
    assert.match(notes, /feat|bootstrap/u);
    assert.equal(notes.match(/^## v1.3.0$/gmu)?.length, 1);
    assert.ok(!notes.includes("Previously released text"));
    const end = writes.length;
    await run("backfill");
    assert.equal(writes.length, end);
    land(45, "docs: update guide", "alice", "guide", "main", main);
    const advanced = main;
    const beforeUntrusted = writes.length;
    commitVerified = false;
    await assert.rejects(run("backfill"), /Unverified backfill commit/u);
    commitVerified = true;
    commitAuthor = { ...author, login: "other[bot]" };
    await assert.rejects(run("backfill"), /Unverified backfill commit/u);
    commitAuthor = author;
    assert.equal(writes.length, beforeUntrusted);
    const savedBackfillBody = backfill.body;
    backfill.body = "Maintainer edit";
    const beforeEdit = writes.length;
    await assert.rejects(run("backfill"), /Existing backfill proposal differs/u);
    assert.equal(writes.length, beforeEdit);
    backfill.body = savedBackfillBody;
    await run("backfill");
    const refreshedBackfill = String(object(backfill.head).sha);
    assert.notEqual(refreshedBackfill, rebuild);
    assert.equal(git(["rev-parse", refreshedBackfill + "^1"]), advanced);
    assert.equal(git(["rev-parse", refreshedBackfill + "^2"]), rebuild);
    assert.equal(git(["diff", "--name-only", advanced, refreshedBackfill]), "CHANGELOG.md");
    const afterRefresh = writes.length;
    await run("backfill");
    assert.equal(writes.length, afterRefresh);
    const backfillLanding = git([
      "commit-tree",
      git(["rev-parse", refreshedBackfill + "^{tree}"]),
      "-p",
      advanced,
      "-m",
      "merge backfill",
    ]);
    Object.assign(backfill, { merged: true, state: "closed", merge_commit_sha: backfillLanding });
    refs.set("heads/main", backfillLanding);
    assert.equal(
      await verifyBackfillLanding(root, new Remote(repository, "synthetic", bot), backfill),
      backfillLanding,
    );
    git(["reset", "--hard", backfillLanding]);
    const beforeObsolete = writes.length;
    await run("backfill");
    assert.equal(writes.length, beforeObsolete);
    backfill.state = "open";
    await assert.rejects(run("backfill"), /close the obsolete proposal/u);
    assert.equal(writes.length, beforeObsolete);

    if (!nested && !imageEnabled) {
      await t.test("adopt an immutable rewrite boundary and publish the next fix", async () => {
        backfill.state = "closed";
        const beforeRecovery = writes.length;
        const rewritten = git(["commit-tree", landing + "^{tree}", "-m", "rewrite"]);
        git(["reset", "--hard", rewritten]);
        for (const path of [
          "Cargo.toml",
          "Cargo.lock",
          "package.json",
          "packages/shared λ/package.json",
        ]) {
          const file = join(root, path);
          writeFileSync(file, readFileSync(file, "utf8").replaceAll("1.3.0", "1.3.1"));
        }
        git(["commit", "-qam", "manual recovery"]);
        main = git(["rev-parse", "HEAD"]);
        git(["tag", "v1.3.1"]);
        refs.set("heads/main", main);
        refs.set("tags/v1.3.1", main);
        const pin = String(pr.number) + ":" + landing + ":v1.3.1:" + main;
        release = { ...published, immutable: true };
        await assert.rejects(run("preview"), /Landing is outside main/u);
        const unrelated = git(["commit-tree", rewritten + "^{tree}", "-m", "unrelated"]);
        git(["tag", "v9.0.0", unrelated]);
        refs.set("tags/v9.0.0", unrelated);
        process.env.ROLLING_RELEASE_RECOVERY = pin.replace("v1.3.1:" + main, "v9.0.0:" + unrelated);
        await assert.rejects(run("preview"), /current stable boundary/u);
        process.env.ROLLING_RELEASE_RECOVERY = pin.replace(main, rewritten);
        await assert.rejects(run("preview"), /recovery/iu);
        process.env.ROLLING_RELEASE_RECOVERY = pin;
        await assert.rejects(run("preview"), /recovery/iu);
        manual = {
          name: "v1.3.1",
          tag_name: "v1.3.1",
          immutable: true,
          draft: false,
          prerelease: false,
        };
        release.immutable = false;
        await assert.rejects(run("preview"), /immutable/iu);
        release.immutable = true;
        manual.draft = true;
        await assert.rejects(run("preview"), /Conflicting history recovery release/u);
        manual.draft = false;
        refs.set("heads/release/next", rewritten);
        await assert.rejects(run("preview"), /protected proposal lineage/u);
        refs.set("heads/release/next", head);

        await run("preview");
        await run("preview");
        trigger(Number(pr.number));
        await assert.rejects(run("promote"), /Landing is outside main/u);
        assert.equal(writes.length, beforeRecovery);
        land(46, "fix: save settings", "alice", "save", "main", main);
        trigger(46);
        process.env.ROLLING_RELEASE_IMAGE_ENABLED = "false";
        await run("propose");
        const saved = writes.length;
        await run("propose");
        assert.equal(writes.length, saved);
        const proposal = [...prs.values()].find((p) => p.state === "open");
        assert.ok(proposal);
        assert.equal(proposal.title, "chore(release): prepare v1.3.2");
        assert.match(String(proposal.body), /#46/u);
        assert.doesNotMatch(String(proposal.body), /#4[1-4]/u);
        const next = String(object(proposal.head).sha);
        assert.equal(git(["rev-parse", next + "^2"]), head);
        main = git(["commit-tree", next + "^{tree}", "-p", main, "-m", "release"]);
        refs.set("heads/main", main);
        git(["reset", "--hard", main]);
        Object.assign(proposal, {
          merged: true,
          state: "closed",
          merge_commit_sha: main,
          merged_at: "2026-01-03",
        });
        links.set(main, [Number(proposal.number)]);
        trigger(Number(proposal.number));
        release = null;
        await run("promote");
        await run("publish");
        assert.equal(refs.get("tags/v1.3.2"), main);
        assert.equal(object(release).body, proposal.body);
        assert.equal(refs.get("tags/v1.3.0"), landing);
      });
    }
    if (nested && imageEnabled) {
      await t.test("recover the current batch after publication and another merge", async () => {
        Object.assign(backfill, { state: "closed", merged_at: "2026-01-03" });
        links.set(backfillLanding, [Number(backfill.number)]);
        main = backfillLanding;
        land(46, "fix: save settings", "alice", "save", "main", main);
        trigger(46);
        interruptCreation = true;
        await assert.rejects(run("propose"), /503/u);
        const orphan = refs.get("heads/release/next");
        assert.ok(orphan);
        assert.equal(git(["rev-parse", orphan + "^2"]), head);
        interruptCreation = false;
        land(47, "feat: export JSON", "bob", "json", "main", main);
        trigger(47);
        const before = writes.length;
        release = null;
        await assert.rejects(run("propose"), /awaits publication/u);
        release = published;
        await run("preview");
        assert.equal(writes.length, before);
        await run("propose");
        const recovered = refs.get("heads/release/next");
        assert.ok(recovered);
        assert.equal(git(["rev-parse", recovered + "^1"]), main);
        assert.equal(git(["rev-parse", recovered + "^2"]), orphan);
        const [proposal] = [...prs.values()].filter((p) => p.state === "open");
        assert.ok(proposal);
        assert.deepEqual(proposal.user, author);
        assert.equal(proposal.title, "chore(release): prepare v1.4.0");
        assert.equal(object(proposal.head).sha, recovered);
        for (const number of [44, 45, 46, 47])
          assert.ok(String(proposal.body).includes("[#" + number + "]"));
        assert.match(git(["show", recovered + ":" + node + "package.json"]), /1\.4\.0/u);
        const saved = writes.length;
        await run("propose");
        assert.equal(writes.length, saved);
        assert.equal([...prs.values()].filter((p) => p.state === "open").length, 1);
        proposal.state = "closed";
        await assert.rejects(run("propose"), /closed, unmerged/u);
        assert.equal(writes.length, saved);
        proposal.state = "open";
        writeFileSync(event, JSON.stringify({ pull_request: { number: proposal.number } }));
        await run("check-proposal");
      });
    }
  });
}
