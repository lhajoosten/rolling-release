import assert from "node:assert/strict";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { publishProposal } from "../src/adapters/proposal-output.ts";
import { parseUniqueJson } from "../src/domain/config/unique-json.ts";
import { planCargoEcosystem } from "../src/domain/proposal/cargo-ecosystem.ts";
import { jsonValueRange } from "../src/domain/proposal/json-source.ts";
import { planPythonEcosystem } from "../src/domain/proposal/python-ecosystem.ts";
import { compareProposalPaths, observeLineEndings } from "../src/domain/proposal/transaction.ts";
import {
  planVersionUpdates,
  poetryContentHash,
  type VersionFileInput,
} from "../src/domain/proposal/version-files.ts";
import { proposalFixture } from "./helpers/proposal-fixture.ts";

function input(
  files: Record<string, string>,
  directories: VersionFileInput["directories"] = {},
): VersionFileInput {
  return {
    paths: Object.keys(files),
    read: (path) => files[path] ?? null,
    directories,
    currentVersion: "1.2.3",
    nextVersion: "1.3.0",
  };
}

void test("[RR-013] Given an empty competing directory created after staging, When committing, Then it is never replaced", async () => {
  const f = await proposalFixture({ versions: false });
  try {
    const output = join(f.outputParent, "new", "artifact");
    let inode = 0n;
    const code = await publishProposal({
      root: f.root,
      source: f.source,
      output,
      write: async (stage) => {
        await mkdir(stage);
        await writeFile(join(stage, "file"), "payload");
        await mkdir(output);
        inode = (await stat(output, { bigint: true })).ino;
      },
    });
    assert.equal(code, "OUTPUT_CONFLICT");
    assert.equal((await stat(output, { bigint: true })).ino, inode);
    assert.deepEqual(await readdir(output), []);
    assert.deepEqual(await readdir(join(f.outputParent, "new")), ["artifact"]);
  } finally {
    await f.cleanup();
  }
});

void test("[RR-013] Given a staged write failure, When aborted, Then no partial public or private output remains", async () => {
  const f = await proposalFixture({ versions: false });
  try {
    const output = join(f.outputParent, "artifact");
    const before = await readdir(f.outputParent);
    await assert.rejects(
      publishProposal({
        root: f.root,
        source: f.source,
        output,
        write: async (stage) => {
          await mkdir(stage);
          await writeFile(join(stage, "first"), "payload");
          assert.deepEqual(
            (await readdir(f.outputParent)).filter((name) => name === "artifact"),
            [],
          );
          throw new Error("storage full");
        },
      }),
      /storage full/u,
    );
    assert.deepEqual(await readdir(f.outputParent), before);
  } finally {
    await f.cleanup();
  }
});

void test("[RR-009/013] Given escaped duplicate JSON names or truncated JSONC tokens, When decoded, Then ownership cannot be ambiguous", () => {
  for (const value of [
    '{"a":1,"\\u0061":2}',
    '[{"data":{"version":"1","version":"2"}}]',
    '{"directories":{},"directories":{}}',
  ])
    assert.throws(() => parseUniqueJson(value), /Duplicate/u);
  assert.deepEqual(parseUniqueJson('[{"a":"{}:"},{"a":true}]'), [{ a: "{}:" }, { a: true }]);
  for (const value of ["", "{", '{"skip":', '{"skip":[1,2', '{"target":', '{"key":1,'])
    assert.throws(() => jsonValueRange(value, ["target"], "fixture"), /truncated/u);
  assert.equal(observeLineEndings("line\rnext"), "mixed");
  assert.equal(compareProposalPaths("one", "one"), 0);
});

const root = '{"name":"app","version":"1.2.3"}';
const local = '{"name":"lib","version":"1.2.3"}';
const workspace = {
  "package.json": root,
  "packages/lib/package.json": local,
  "pnpm-workspace.yaml": "packages: ['packages/*']",
};
const importer = { ".": {}, "packages/lib": {} };

void test("[RR-009] Given a nested pnpm workspace, When a member links to its parent, Then specifiers stay aligned without touching unrelated data", () => {
  const member = '{"name":"lib","version":"1.2.3","dependencies":{"app":"workspace:^1.2.3"}}';
  const lock = `lockfileVersion: '9.0'
importers:
  .: {}
  packages/lib:
    dependencies:
      app:
        specifier: 'workspace:^1.2.3'
        version: link:../..
      external: {specifier: 1.2.3, version: 1.2.3}
`;
  const files = {
    "ui/package.json": root,
    "ui/packages/lib/package.json": member,
    "ui/pnpm-workspace.yaml": "packages: ['.', 'packages/*']",
    "ui/pnpm-lock.yaml": lock,
  };
  const plan = planVersionUpdates(input(files, { node: "ui" }));
  assert.ok(plan.ok);
  assert.equal(
    plan.files.find((f) => f.path === "ui/pnpm-lock.yaml")?.content,
    lock.replace("workspace:^1.2.3", "workspace:^1.3.0"),
  );
  for (const bad of ["link:../../..", "link:../", "link:../other", "registry:1.2.3"]) {
    const result = planVersionUpdates(
      input({ ...files, "ui/pnpm-lock.yaml": lock.replace("link:../..", bad) }, { node: "ui" }),
    );
    assert.equal(result.ok, false, bad);
  }
});

void test("[RR-009] Given stale shared locks, When planning, Then only exact importers and link targets are permitted", () => {
  for (const data of [
    {},
    { importers: { ".": {} } },
    { importers: { ".": {}, ghost: {} } },
    { importers: { ...importer, ".": null } },
    { importers: { ...importer, ".": { dependencies: "bad" } } },
    {
      importers: {
        ...importer,
        ".": { dependencies: { lib: { specifier: "1.2.3", version: "link:packages/lib" } } },
      },
    },
  ]) {
    const result = planVersionUpdates(
      input({ ...workspace, "pnpm-lock.yaml": JSON.stringify(data) }),
    );
    assert.equal(result.ok, false, JSON.stringify(data));
  }
  const result = planVersionUpdates(
    input({ ...workspace, "pnpm-lock.yaml": JSON.stringify({ importers: importer }) }),
  );
  assert.ok(result.ok);
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["package.json", "packages/lib/package.json"],
  );
  const invalid = planVersionUpdates(
    input({ ...workspace, "packages/lib/package-lock.json": "{}" }),
  );
  assert.equal(invalid.ok, false);
  const rootWithLocal = '{"name":"app","version":"1.2.3","dependencies":{"lib":"workspace:*"}}';
  const link = { specifier: "workspace:*", version: "link:./packages/lib" };
  const valid = planVersionUpdates(
    input({
      ...workspace,
      "package.json": rootWithLocal,
      "pnpm-lock.yaml": JSON.stringify({
        importers: { ...importer, ".": { dependencies: { lib: link } } },
      }),
    }),
  );
  assert.equal(valid.ok, true);
});

void test("[RR-009] Given invalid workspace declarations and stale npm or Bun members, When planned, Then no partial file list is returned", () => {
  const app = { name: "app", version: "1.2.3", workspaces: { packages: ["packages/*"] } };
  const npm = {
    version: "1.2.3",
    lockfileVersion: 3,
    packages: { "": { version: "1.2.3" }, "packages/lib": { version: "1.2.3" } },
  };
  const files = { "package.json": JSON.stringify(app), "packages/lib/package.json": local };
  for (const data of [
    { "package.json": "[]" },
    { "package.json": "{}" },
    { "package.json": JSON.stringify({ ...app, workspaces: 3 }) },
    { "package.json": JSON.stringify({ ...app, dependencies: 42 }) },
    { "package.json": JSON.stringify({ ...app, dependencies: { lib: 42 } }) },
    { "package-lock.json": "{}" },
    { "package-lock.json": JSON.stringify({ ...npm, packages: {} }) },
    { "package-lock.json": JSON.stringify({ ...npm, packages: { "": { version: "1.2.3" } } }) },
    {
      "package-lock.json": JSON.stringify({
        ...npm,
        packages: { "": { version: "1.2.3", dependencies: 5 } },
      }),
    },
    { "bun.lock": "{}" },
    { "bun.lock": '{"lockfileVersion":1,"workspaces":{}}' },
    { "bun.lock": '{"lockfileVersion":1,"workspaces":{"":{"version":"1.0.0"}}}' },
    { "bun.lock": '{"lockfileVersion":1,"workspaces":{"":{},"packages/lib":{"version":"1.0.0"}}}' },
    { "bun.lock": '{"lockfileVersion":1,"workspaces":{"":{}}}' },
  ])
    assert.equal(planVersionUpdates(input({ ...files, ...data })).ok, false, JSON.stringify(data));
  const bun =
    '{"lockfileVersion":1,"workspaces":{"":{"note":"a \\"quoted\\" value"},"packages/lib":{"version":"1.2.3"},},}';
  const result = planVersionUpdates(input({ ...files, "bun.lock": bun }));
  assert.ok(result.ok);
  assert.equal(
    result.files.find((f) => f.path === "bun.lock")?.content,
    bun.replace("1.2.3", "1.3.0"),
  );
});

void test("[RR-011] Given invalid nested Cargo roots and unsafe glob results, When resolved, Then no independent member escapes the scope", () => {
  const toml = '[workspace]\nmembers=["crates/*"]\n[workspace.package]\nversion="1.2.3"\n';
  const manifest = '[package]\nname="app"\nversion.workspace=true\n';
  for (const files of [
    { "rust/Cargo.toml": "invalid[" },
    { "rust/Cargo.toml": "workspace = false" },
    { "rust/Cargo.toml": toml.replace("crates/*", ".") },
    { "rust/Cargo.toml": toml, "rust/crates/$bad/Cargo.toml": manifest },
    {
      "rust/Cargo.toml": toml,
      ...Object.fromEntries(
        Array.from({ length: 26 }, (_, i) => [`rust/crates/c${i}/Cargo.toml`, manifest]),
      ),
    },
  ])
    assert.equal(planVersionUpdates(input(files, { cargo: "rust" })).ok, false);
  const plan = planVersionUpdates(
    input({ "rust/Cargo.toml": toml, "rust/crates/app/Cargo.toml": manifest }, { cargo: "rust" }),
  );
  assert.ok(plan.ok);
  assert.deepEqual(
    plan.files.map((file) => file.path),
    ["rust/Cargo.toml"],
  );
  assert.throws(() => planCargoEcosystem({ ...input({}), root: "" }), /Cargo.toml/u);
});

void test("[RR-010] Given a Poetry lock without a required direct or transitive record, When checked, Then a matching content hash alone is insufficient", async () => {
  const base = new URL("./fixtures/poetry/", import.meta.url);
  const get = async (path: string) => readFile(new URL(path, base), "utf8");
  const manifest = await get("pyproject.toml");
  const lock = await get("poetry.lock");
  const member = await get("localpkg/pyproject.toml");
  const plan = (text: string, raw = lock) =>
    planVersionUpdates(
      input({
        "pyproject.toml": text,
        "localpkg/pyproject.toml": member,
        "poetry.lock": raw.replace(poetryContentHash(manifest), poetryContentHash(text)),
      }),
    );
  assert.ok(plan(manifest).ok);
  for (const extra of [
    "missing = '1'",
    "[tool.poetry.group.dev.dependencies]\nmissing = '1'",
    "[project]\ndependencies=['missing>=1']",
    "[project]\ndependencies=['localpkg; python_version < \"3.12\"']",
  ]) {
    const result = plan(manifest + extra + "\n");
    assert.equal(result.ok, false, extra);
  }
  const edge = lock.replace(
    "[package.source]",
    "[package.dependencies]\nmissing = '1'\n[package.source]",
  );
  assert.equal(plan(manifest, edge).ok, false);
  assert.equal(plan(manifest, lock.replace("colorama", "absent")).ok, false);
  assert.equal(
    plan(manifest.replace("develop = true", "markers = \"sys_platform == 'linux'\"")).ok,
    false,
  );
  assert.equal(plan(manifest + "optional = {version='*', optional=true}\n").ok, true);
  assert.equal(
    planVersionUpdates(input({ "pyproject.toml": manifest, "localpkg/pyproject.toml": member })).ok,
    false,
  );
  assert.throws(() => planPythonEcosystem({ ...input({}), root: "" }), /pyproject.toml/u);
});

void test("[RR-010] Given a nested uv workspace, When ownership or static lock data is incomplete, Then the whole scope blocks", () => {
  const project = '[project]\nname="local_pkg"\nversion="1.2.3"\n';
  const lock = `version = 1
[[package]]
name = "local-pkg"
version = '1.2.3'
source = { virtual = "libs/pkg" }
`;
  const files = {
    "api/pyproject.toml": '[tool.uv.workspace]\nmembers=["libs/*"]\n',
    "api/libs/pkg/pyproject.toml": project,
    "api/uv.lock": lock,
  };
  const plan = (changes: Record<string, string>) =>
    planVersionUpdates(input({ ...files, ...changes }, { python: "api" }));
  const result = plan({});
  assert.ok(result.ok);
  assert.deepEqual(result.files, [
    { path: "api/libs/pkg/pyproject.toml", content: project.replace("1.2.3", "1.3.0") },
    { path: "api/uv.lock", content: lock.replace("1.2.3", "1.3.0") },
  ]);
  for (const changes of [
    { "api/pyproject.toml": files["api/pyproject.toml"].replace("libs", "ghost") },
    { "api/libs/other/pyproject.toml": project.replace("local_pkg", "local-pkg") },
    { "api/libs/pkg/pyproject.toml": project.replace('"1.2.3"', "42") },
    { "api/uv.lock": lock.replace("version = 1", "version = 2") },
    { "api/uv.lock": lock.replace("source =", "unknown =") },
    { "api/uv.lock": lock.replace("libs/pkg", "elsewhere") },
  ])
    assert.equal(plan(changes).ok, false, JSON.stringify(changes));
});

function projectWithPoetryLock(deps: string) {
  const source = `[project]
name="app"
version="1.2.3"
dependencies=[${deps}]
`;
  const lock = `package=[]
[metadata]
lock-version = "2.1"
content-hash = "${poetryContentHash(source)}"
`;
  return planVersionUpdates(input({ "pyproject.toml": source, "poetry.lock": lock }));
}

void test("[RR-010] Given PEP 621 declarations with a Poetry lock, When verifying witnesses, Then unconditional requirements need coverage", () => {
  assert.ok(projectWithPoetryLock("").ok);
  assert.ok(projectWithPoetryLock(`"colorama; sys_platform == 'win32'"`).ok);
  for (const dependency of ['"colorama"', '"@invalid"', "false"])
    assert.equal(projectWithPoetryLock(dependency).ok, false, dependency);
  assert.throws(
    () => poetryContentHash('[tool.poetry.dependencies]\nexample = "\u00fc"\n'),
    /Non-ASCII/u,
  );
});

void test("[RR-009] Given two pnpm lock documents, When updating project specifiers, Then manager data stays byte-identical and mixed ownership blocks", () => {
  const manifest = '{"name":"app","version":"1.2.3","dependencies":{"lib":"workspace:~1.2.3"}}';
  const project = `importers:
  .:
    dependencies:
      lib:
        specifier: "workspace:~1.2.3"
        version: link:packages/lib
  packages/lib: {}
`;
  const plan = (config: string, body = project) =>
    planVersionUpdates(
      input({
        ...workspace,
        "package.json": manifest,
        "pnpm-lock.yaml": config + "\n---\n" + body,
      }),
    );
  const manager = "importers: {'.': {packageManagerDependencies: {pnpm: 1.2.3}}}";
  const result = plan(manager);
  assert.ok(result.ok);
  assert.equal(
    result.files.find((f) => f.path === "pnpm-lock.yaml")?.content,
    manager + "\n---\n" + project.replace("1.2.3", "1.3.0"),
  );
  for (const invalid of [
    "importers: {}",
    "importers: {'.': null}",
    "importers: {'.': {dependencies: {}}}",
  ])
    assert.equal(plan(invalid).ok, false, invalid);
  assert.equal(
    plan(manager, project.replace('"workspace:~1.2.3"', '"workspace:\\u007e1.2.3"')).ok,
    false,
  );
  assert.equal(
    plan(
      manager,
      project.replace(
        'specifier: "workspace:~1.2.3"',
        'saved: &value "workspace:~1.2.3"\n        specifier: *value',
      ),
    ).ok,
    false,
  );
});
