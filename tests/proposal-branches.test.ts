import assert from "node:assert/strict";
import { test } from "node:test";

import { planNodeEcosystem } from "../src/domain/proposal/node-ecosystem.ts";
import { poetryContentHash, planVersionUpdates } from "../src/domain/proposal/version-files.ts";
import type { VersionFileInput } from "../src/domain/proposal/version-files.ts";

function fixture(
  files: readonly (readonly [string, string])[],
  overrides: Partial<VersionFileInput> = {},
): VersionFileInput {
  const contents = new Map(files);
  return {
    directories: {},
    currentVersion: "1.2.0",
    nextVersion: "1.3.0",
    read: (path) => contents.get(path) ?? null,
    paths: [...contents.keys()].toSorted(),
    ...overrides,
  };
}

const npmManifest = (version: string) => `{"name":"widget","version":"${version}"}\n`;
const npmWorkspaceLock = (version: string) =>
  `{"name":"widget","version":"${version}","lockfileVersion":3,"packages":{"":{"name":"widget","version":"${version}"}}}\n`;

void test("[RR-009] Given a divergent root manifest, When planned, Then the scope is rejected", () => {
  const result = planVersionUpdates(fixture([["package.json", npmManifest("1.1.0")]]));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-divergent");
  assert.equal(result.failure.path, "package.json");
});

void test("[RR-009] Given malformed member manifests, When planned, Then the scope is rejected", () => {
  const root = '{"name":"widget","version":"1.2.0","workspaces":["packages/*"]}\n';
  const cases: readonly (readonly [string, string, string])[] = [
    ["invalid JSON", "{not json", "layout-unsupported"],
    ["missing name", '{"version":"1.2.0"}\n', "layout-unsupported"],
    ["non-string version", '{"name":"foo","version":1.2}\n', "layout-unsupported"],
    ["divergent version", '{"name":"foo","version":"1.1.0"}\n', "version-divergent"],
  ];

  for (const [label, member, kind] of cases) {
    const result = planVersionUpdates(
      fixture([
        ["package.json", root],
        ["packages/foo/package.json", member],
      ]),
    );
    assert.equal(result.ok, false, label);
    if (result.ok) return;
    assert.equal(result.failure.kind, kind, label);
  }

  const duplicate = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["packages/foo/package.json", '{"name":"same","version":"1.2.0"}\n'],
      ["packages/bar/package.json", '{"name":"same","version":"1.2.0"}\n'],
    ]),
  );
  assert.equal(duplicate.ok, false);
  if (duplicate.ok) return;
  assert.equal(duplicate.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given a workspace lockfile with a stale root version, When planned, Then it is rejected", () => {
  const root = '{"name":"widget","version":"1.2.0","workspaces":["packages/*"]}\n';
  const foo = '{"name":"foo","version":"1.2.0"}\n';
  const lock = npmWorkspaceLock("1.1.0");
  const result = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["package-lock.json", lock],
      ["packages/foo/package.json", foo],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-divergent");
  assert.equal(result.failure.path, "package-lock.json");
});

void test("[RR-009] Given a workspace npm-shrinkwrap lockfile, When planned, Then it updates", () => {
  const root = '{"name":"widget","version":"1.2.0","workspaces":["packages/*"]}\n';
  const foo = '{"name":"foo","version":"1.2.0"}\n';
  const lock = `{"name":"widget","version":"1.2.0","lockfileVersion":3,"packages":{"":{"name":"widget","version":"1.2.0"},"packages/foo":{"name":"foo","version":"1.2.0"}}}\n`;
  const result = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["npm-shrinkwrap.json", lock],
      ["packages/foo/package.json", foo],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["npm-shrinkwrap.json", "package.json", "packages/foo/package.json"],
  );
  assert.equal(
    result.files.find((file) => file.path === "npm-shrinkwrap.json")?.content,
    lock.replaceAll("1.2.0", "1.3.0"),
  );
});

void test("[RR-009] Given a dual-document pnpm lock, When planned, Then the project document updates", () => {
  const root = '{"name":"widget","version":"1.2.0","dependencies":{"foo":"1.2.0"}}\n';
  const foo = '{"name":"foo","version":"1.2.0"}\n';
  const workspace = "packages:\n  - 'packages/*'\n";
  const lock = `importers:

  .:
    configDependencies:
      some-config: ^1.0.0
---
lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      foo:
        specifier: 1.2.0
        version: link:packages/foo

  packages/foo: {}
`;
  const result = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["pnpm-workspace.yaml", workspace],
      ["pnpm-lock.yaml", lock],
      ["packages/foo/package.json", foo],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(
    result.files.find((file) => file.path === "pnpm-lock.yaml")?.content,
    lock.replace("specifier: 1.2.0", "specifier: 1.3.0"),
  );
});

void test("[RR-009] Given invalid pnpm workspace documents, When planned, Then the scope is rejected", () => {
  const root = '{"name":"widget","version":"1.2.0","dependencies":{"foo":"1.2.0"}}\n';
  const foo = '{"name":"foo","version":"1.2.0"}\n';
  const workspace = "packages:\n  - 'packages/*'\n";

  const malformed = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["pnpm-workspace.yaml", workspace],
      ["pnpm-lock.yaml", "lockfileVersion: '9.0'\nimporters: [\n  broken: {\n"],
      ["packages/foo/package.json", foo],
    ]),
  );
  assert.equal(malformed.ok, false);
  if (malformed.ok) return;
  assert.equal(malformed.failure.kind, "layout-unsupported");

  const badLayout = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["pnpm-workspace.yaml", workspace],
      [
        "pnpm-lock.yaml",
        `importers:\n\n  .:\n    configDependencies:\n      some-config: ^1.0.0\n---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    configDependencies:\n      x: ^1.0.0\n`,
      ],
      ["packages/foo/package.json", foo],
    ]),
  );
  assert.equal(badLayout.ok, false);
  if (badLayout.ok) return;
  assert.equal(badLayout.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given conflicting or malformed pnpm workspace configuration, When planned, Then it is rejected", () => {
  const root = '{"name":"widget","version":"1.2.0","workspaces":["packages/*"]}\n';
  const foo = '{"name":"foo","version":"1.2.0"}\n';

  const conflicting = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["pnpm-workspace.yaml", "packages:\n  - 'other/*'\n"],
      ["packages/foo/package.json", foo],
    ]),
  );
  assert.equal(conflicting.ok, false);
  if (conflicting.ok) return;
  assert.equal(conflicting.failure.kind, "layout-unsupported");

  const malformed = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["pnpm-workspace.yaml", "packages: [\n broken: {\n"],
      ["packages/foo/package.json", foo],
    ]),
  );
  assert.equal(malformed.ok, false);
  if (malformed.ok) return;
  assert.equal(malformed.failure.kind, "layout-unsupported");

  const nonString = planVersionUpdates(
    fixture([["package.json", '{"name":"widget","version":"1.2.0","workspaces":[42]}\n']]),
  );
  assert.equal(nonString.ok, false);
  if (nonString.ok) return;
  assert.equal(nonString.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given a Bun lock with comments, When planned, Then comments survive and unterminated comments block", () => {
  const manifest =
    '{\n  "name": "widget",\n  "version": "1.2.0",\n  "workspaces": ["packages/*"]\n}\n';
  const foo = '{\n  "name": "foo",\n  "version": "1.2.0"\n}\n';
  const bunLock = `{
  // workspace lock
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "widget",
      "version": "1.2.0"
    },
    "packages/foo": { /* member */
      "name": "foo",
      "version": "1.2.0"
    }
  }
}
`;
  const result = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["bun.lock", bunLock],
      ["packages/foo/package.json", foo],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const updated = result.files.find((file) => file.path === "bun.lock")?.content;
  assert.ok(updated);
  assert.ok(updated.includes("// workspace lock"));
  assert.ok(updated.includes("/* member */"));
  assert.equal(updated, bunLock.replaceAll('"1.2.0"', '"1.3.0"'));

  const unterminated = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      [
        "bun.lock",
        '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": { "version": "1.2.0" /* open\n}\n',
      ],
      ["packages/foo/package.json", foo],
    ]),
  );
  assert.equal(unterminated.ok, false);
  if (unterminated.ok) return;
  assert.equal(unterminated.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given a Bun lock without workspace configuration, When planned, Then the root-only workspace updates", () => {
  const manifest = '{"name":"widget","version":"1.2.0"}\n';
  const bunLock =
    '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "widget",\n      "version": "1.2.0"\n    }\n  }\n}\n';
  const result = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["bun.lock", bunLock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["bun.lock", "package.json"],
  );
});

void test("[RR-009] Given a Bun lock alongside package.json, When planned, Then the binary lock blocks", () => {
  const result = planVersionUpdates(
    fixture([
      ["package.json", npmManifest("1.2.0")],
      ["bun.lockb", "binary"],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given a listed but unreadable member, When planned, Then the planner rejects the pair", () => {
  const root = '{"name":"widget","version":"1.2.0","workspaces":["packages/*"]}\n';
  const result = planVersionUpdates(
    fixture([["package.json", root]], {
      paths: ["package.json", "packages/foo/package.json"],
    }),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
  assert.match(result.failure.detail, /Tracked member manifest is missing/u);
});

void test("[RR-009] Given an empty plan input reader failure, When planned, Then the error propagates", () => {
  assert.throws(
    () =>
      planVersionUpdates({
        directories: {},
        currentVersion: "1.2.0",
        nextVersion: "1.3.0",
        read: () => {
          throw new Error("reader unavailable");
        },
        paths: [],
      }),
    /reader unavailable/u,
  );
});

void test("[RR-009] Given direct ecosystem inputs, When the manifest is absent, Then locks block and nothing else does", () => {
  const absent = planNodeEcosystem({
    paths: [],
    read: () => null,
    root: "",
    currentVersion: "1.2.0",
    nextVersion: "1.3.0",
  });
  assert.deepEqual(absent, { present: false, capturedVersion: null, files: [] });

  assert.throws(
    () =>
      planNodeEcosystem({
        paths: ["package-lock.json"],
        read: (path) => (path === "package-lock.json" ? npmWorkspaceLock("1.2.0") : null),
        root: "",
        currentVersion: "1.2.0",
        nextVersion: "1.3.0",
      }),
    /A package lockfile requires package\.json\./u,
  );
});

void test("[RR-010] Given malformed or version-less Python manifests, When planned, Then the scope is rejected", () => {
  const invalid = planVersionUpdates(fixture([["pyproject.toml", "project = [\n"]]));
  assert.equal(invalid.ok, false);
  if (invalid.ok) return;
  assert.equal(invalid.failure.kind, "layout-unsupported");

  const versionless = planVersionUpdates(fixture([["pyproject.toml", '[project]\nname = "w"\n']]));
  assert.equal(versionless.ok, false);
  if (versionless.ok) return;
  assert.equal(versionless.failure.kind, "layout-unsupported");
  assert.match(versionless.failure.detail, /requires static project.version/u);
});

void test("[RR-010] Given a stale or malformed uv.lock, When planned, Then the scope is rejected", () => {
  const manifest = '[project]\nname = "widget"\nversion = "1.2.0"\n';
  const stale =
    'version = 1\n\n[[package]]\nname = "widget"\nversion = "1.1.0"\nsource = { editable = "." }\n';
  const staleResult = planVersionUpdates(
    fixture([
      ["pyproject.toml", manifest],
      ["uv.lock", stale],
    ]),
  );
  assert.equal(staleResult.ok, false);
  if (staleResult.ok) return;
  assert.equal(staleResult.failure.kind, "version-divergent");
  assert.equal(staleResult.failure.path, "uv.lock");

  const malformed = planVersionUpdates(
    fixture([
      ["pyproject.toml", manifest],
      ["uv.lock", "version = [\n"],
    ]),
  );
  assert.equal(malformed.ok, false);
  if (malformed.ok) return;
  assert.equal(malformed.failure.kind, "layout-unsupported");
});

void test("[RR-010] Given inconsistent uv workspace locks, When planned, Then the scope is rejected", () => {
  const rootManifest = '[tool.uv.workspace]\nmembers = ["packages/*"]\n';
  const member = '[project]\nname = "alpha"\nversion = "1.2.0"\n';

  const noName = planVersionUpdates(
    fixture([
      ["pyproject.toml", rootManifest],
      ["packages/alpha/pyproject.toml", '[project]\nversion = "1.2.0"\n'],
    ]),
  );
  assert.equal(noName.ok, false);
  if (noName.ok) return;
  assert.equal(noName.failure.kind, "layout-unsupported");
  assert.match(noName.failure.detail, /static project name/u);

  const listedButUnreadable = planVersionUpdates(
    fixture([["pyproject.toml", rootManifest]], {
      paths: ["packages/alpha/pyproject.toml", "pyproject.toml"],
    }),
  );
  assert.equal(listedButUnreadable.ok, false);
  if (listedButUnreadable.ok) return;
  assert.equal(listedButUnreadable.failure.kind, "layout-unsupported");

  const memberLock = `version = 1

[[package]]
name = "alpha"
version = "1.2.0"
source = { editable = "packages/alpha" }
`;
  const mismatched = planVersionUpdates(
    fixture([
      ["pyproject.toml", rootManifest],
      ["packages/alpha/pyproject.toml", member],
      ["uv.lock", memberLock.replace('version = "1.2.0"\nsource', 'version = "1.1.0"\nsource')],
    ]),
  );
  assert.equal(mismatched.ok, false);
  if (mismatched.ok) return;
  assert.equal(mismatched.failure.kind, "version-divergent");

  const omitted = planVersionUpdates(
    fixture([
      ["pyproject.toml", rootManifest],
      ["packages/alpha/pyproject.toml", member],
      [
        "uv.lock",
        'version = 1\n\n[[package]]\nname = "other"\nversion = "9.9.9"\nsource = { registry = "https://example.invalid" }\n',
      ],
    ]),
  );
  assert.equal(omitted.ok, false);
  if (omitted.ok) return;
  assert.equal(omitted.failure.kind, "version-divergent");
  assert.match(omitted.failure.detail, /omits workspace members/u);

  const ghost = planVersionUpdates(
    fixture([
      ["pyproject.toml", rootManifest],
      ["packages/alpha/pyproject.toml", member],
      [
        "uv.lock",
        `${memberLock}\n[[package]]\nname = "ghost"\nversion = "1.2.0"\nsource = { editable = "packages/ghost" }\n`,
      ],
    ]),
  );
  assert.equal(ghost.ok, false);
  if (ghost.ok) return;
  assert.equal(ghost.failure.kind, "layout-unsupported");
  assert.match(ghost.failure.detail, /Unrecognized local uv lock package/u);
});

void test("[RR-010] Given a bootstrap Python version, When planned, Then only bootstrap versions are accepted", () => {
  const result = planVersionUpdates(
    fixture([["pyproject.toml", '[project]\nname = "widget"\nversion = "1.2.0"\n']], {
      currentVersion: null,
    }),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-divergent");
  assert.match(result.failure.detail, /0\.0\.0 or 0\.1\.0/u);
});

const poetryPathDependencyLock = (hash: string) =>
  `[[package]]\nname = "alpha-check"\nversion = "1.2.0"\n\n[metadata]\nlock-version = "2.1"\ncontent-hash = "${hash}"\n`;

void test("[RR-010] Given invalid Poetry path dependencies, When planned, Then the scope is rejected", () => {
  const base = '[tool.poetry]\nname = "widget"\nversion = "1.2.0"\n\n[tool.poetry.dependencies]\n';

  const groupPath = `${base}python = ">=3.12"\n\n[tool.poetry.group.dev.dependencies]\nalpha-check = { path = "packages/alpha" }\n`;
  const group = planVersionUpdates(
    fixture([
      ["pyproject.toml", groupPath],
      ["poetry.lock", poetryPathDependencyLock("0".repeat(64))],
    ]),
  );
  assert.equal(group.ok, false);
  if (group.ok) return;
  assert.equal(group.failure.kind, "layout-unsupported");
  assert.match(group.failure.detail, /dependency groups are unsupported/u);

  const unsafe = `${base}alpha-check = { path = "../outside" }\n`;
  const unsafeResult = planVersionUpdates(
    fixture([
      ["pyproject.toml", unsafe],
      ["poetry.lock", poetryPathDependencyLock("0".repeat(64))],
    ]),
  );
  assert.equal(unsafeResult.ok, false);
  if (unsafeResult.ok) return;
  assert.equal(unsafeResult.failure.kind, "layout-unsupported");
  assert.match(unsafeResult.failure.detail, /Unsafe Poetry path dependency/u);

  const missingMember = `${base}alpha-check = { path = "packages/alpha" }\n`;
  const missing = planVersionUpdates(
    fixture([
      ["pyproject.toml", missingMember],
      ["poetry.lock", poetryPathDependencyLock("0".repeat(64))],
    ]),
  );
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.failure.kind, "layout-unsupported");
});

void test("[RR-011] Given invalid Cargo input, When planned, Then the scope is rejected", () => {
  const invalidToml = planVersionUpdates(fixture([["Cargo.toml", "not = [toml"]]));
  assert.equal(invalidToml.ok, false);
  if (invalidToml.ok) return;
  assert.equal(invalidToml.failure.kind, "layout-unsupported");
  assert.match(invalidToml.failure.detail, /valid TOML/u);
});

void test("[RR-011] Given an external package at the proposed version, When planned, Then the scope is rejected as ambiguous", () => {
  const root = `[workspace]
members = ["crates/cli", "crates/core"]

[workspace.package]
version = "1.2.3"
`;
  const cli = `[package]
name = "upkeep-cli"
version.workspace = true
`;
  const core = `package = { name = "upkeep-core", version.workspace = true }
`;
  const lock = `version = 4

[[package]]
name = "upkeep-cli"
version = "1.2.3"

[[package]]
name = "upkeep-core"
version = "1.2.3"

[[package]]
name = "upkeep-core"
version = "1.3.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abcdef"
`;
  const result = planVersionUpdates(
    fixture(
      [
        ["Cargo.toml", root],
        ["crates/cli/Cargo.toml", cli],
        ["crates/core/Cargo.toml", core],
        ["Cargo.lock", lock],
      ],
      { currentVersion: "1.2.3", nextVersion: "1.3.0" },
    ),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-ambiguous");
  assert.match(result.failure.detail, /already resolves an external upkeep-core/u);
});

void test("[RR-010] Given nested Poetry path dependencies, When planned, Then the scope is rejected", () => {
  const root =
    '[tool.poetry]\nname = "widget"\nversion = "1.2.0"\n\n[tool.poetry.dependencies]\nalpha-check = { path = "packages/alpha" }\n';
  const member =
    '[tool.poetry]\nname = "alpha-check"\nversion = "1.2.0"\n\n[tool.poetry.dependencies]\ndeep = { path = "../deep" }\n';
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", root],
      ["packages/alpha/pyproject.toml", member],
      [
        "poetry.lock",
        `[[package]]\nname = "alpha-check"\nversion = "1.2.0"\n\n[metadata]\nlock-version = "2.1"\ncontent-hash = "${"0".repeat(64)}"\n`,
      ],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
  assert.match(result.failure.detail, /Nested Poetry path dependencies are unsupported/u);
});

void test("[RR-010] Given inconsistent Poetry locks, When planned, Then the scope is rejected", () => {
  const root =
    '[tool.poetry]\nname = "widget"\nversion = "1.2.0"\n\n[tool.poetry.dependencies]\nalpha-check = { path = "packages/alpha" }\n';
  const member = '[tool.poetry]\nname = "alpha-check"\nversion = "1.2.0"\n';
  const base: readonly (readonly [string, string])[] = [
    ["pyproject.toml", root],
    ["packages/alpha/pyproject.toml", member],
  ];
  const hash = poetryContentHash(root);

  const noPackages = planVersionUpdates(
    fixture([
      ...base,
      ["poetry.lock", `[metadata]\nlock-version = "2.1"\ncontent-hash = "${hash}"\n`],
    ]),
  );
  assert.equal(noPackages.ok, false);
  if (noPackages.ok) return;
  assert.equal(noPackages.failure.kind, "layout-unsupported");

  const versionMismatch = planVersionUpdates(
    fixture([
      ...base,
      [
        "poetry.lock",
        `[[package]]\nname = "alpha-check"\nversion = "1.1.0"\n\n[package.source]\ntype = "directory"\nurl = "packages/alpha"\n\n[metadata]\nlock-version = "2.1"\ncontent-hash = "${hash}"\n`,
      ],
    ]),
  );
  assert.equal(versionMismatch.ok, false);
  if (versionMismatch.ok) return;
  assert.equal(versionMismatch.failure.kind, "version-divergent");
  assert.match(versionMismatch.failure.detail, /Poetry lock does not match/u);

  const omitted = planVersionUpdates(
    fixture([
      ...base,
      [
        "poetry.lock",
        `[[package]]\nname = "other"\nversion = "9.9.9"\n\n[metadata]\nlock-version = "2.1"\ncontent-hash = "${hash}"\n`,
      ],
    ]),
  );
  assert.equal(omitted.ok, false);
  if (omitted.ok) return;
  assert.equal(omitted.failure.kind, "version-divergent");
  assert.match(omitted.failure.detail, /omits path projects/u);

  const unrecognized = planVersionUpdates(
    fixture([
      ...base,
      [
        "poetry.lock",
        `[[package]]\nname = "alpha-check"\nversion = "1.2.0"\n\n[package.source]\ntype = "directory"\nurl = "packages/alpha"\n\n[[package]]\nname = "ghost"\nversion = "1.0.0"\n\n[package.source]\ntype = "directory"\nurl = "packages/ghost"\n\n[metadata]\nlock-version = "2.1"\ncontent-hash = "${hash}"\n`,
      ],
    ]),
  );
  assert.equal(unrecognized.ok, false);
  if (unrecognized.ok) return;
  assert.equal(unrecognized.failure.kind, "layout-unsupported");
  assert.match(unrecognized.failure.detail, /Unrecognized Poetry directory package/u);

  const devDependency =
    '[tool.poetry]\nname = "widget"\nversion = "1.2.0"\n\n[tool.poetry.dev-dependencies]\nalpha-check = { path = "packages/alpha" }\n';
  const dev = planVersionUpdates(
    fixture([
      ["pyproject.toml", devDependency],
      [
        "poetry.lock",
        `[[package]]\nname = "alpha-check"\nversion = "1.2.0"\n\n[metadata]\nlock-version = "2.1"\ncontent-hash = "${poetryContentHash(devDependency)}"\n`,
      ],
    ]),
  );
  assert.equal(dev.ok, false);
  if (dev.ok) return;
  assert.equal(dev.failure.kind, "layout-unsupported");
  assert.match(dev.failure.detail, /dependency groups are unsupported/u);
});

void test("[RR-010] Given uv workspace edge cases, When planned, Then the planner rejects or includes them explicitly", () => {
  const member = '[project]\nname = "alpha"\nversion = "1.2.0"\n';

  const excluded = planVersionUpdates(
    fixture([
      [
        "pyproject.toml",
        '[tool.uv.workspace]\nmembers = ["packages/*"]\nexclude = ["packages/skip"]\n',
      ],
      ["packages/alpha/pyproject.toml", member],
    ]),
  );
  assert.equal(excluded.ok, false);
  if (excluded.ok) return;
  assert.equal(excluded.failure.kind, "layout-unsupported");

  const nonArray = planVersionUpdates(
    fixture([
      ["pyproject.toml", '[tool.uv.workspace]\nmembers = "packages/*"\n'],
      ["packages/alpha/pyproject.toml", member],
    ]),
  );
  assert.equal(nonArray.ok, false);
  if (nonArray.ok) return;
  assert.equal(nonArray.failure.kind, "layout-unsupported");

  const rootOnly = planVersionUpdates(
    fixture([["pyproject.toml", '[tool.uv.workspace]\nmembers = ["."]\n']], {
      currentVersion: null,
    }),
  );
  assert.equal(rootOnly.ok, false);
  if (rootOnly.ok) return;
  assert.equal(rootOnly.failure.kind, "layout-unsupported");
  assert.match(rootOnly.failure.detail, /Workspace has no captured version/u);

  const tooMany: (readonly [string, string])[] = [
    ["pyproject.toml", '[tool.uv.workspace]\nmembers = ["packages/*"]\n'],
  ];
  for (let index = 0; index < 201; index++)
    tooMany.push([`packages/p${index}/pyproject.toml`, member]);
  const overflow = planVersionUpdates(fixture(tooMany));
  assert.equal(overflow.ok, false);
  if (overflow.ok) return;
  assert.equal(overflow.failure.kind, "layout-unsupported");
  assert.match(overflow.failure.detail, /Too many uv workspace members/u);
});

void test("[RR-010] Given a versioned uv workspace root, When planned, Then the root is a member too", () => {
  const root =
    '[project]\nname = "root"\nversion = "1.2.0"\n\n[tool.uv.workspace]\nmembers = ["packages/*"]\n';
  const member = '[project]\nname = "alpha"\nversion = "1.2.0"\n';
  const lock = `version = 1

[[package]]
name = "root"
version = "1.2.0"
source = { editable = "." }

[[package]]
name = "alpha"
version = "1.2.0"
source = { editable = "packages/alpha" }
`;
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", root],
      ["packages/alpha/pyproject.toml", member],
      ["uv.lock", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["packages/alpha/pyproject.toml", "pyproject.toml", "uv.lock"],
  );
});

void test("[RR-010] Given disagreeing Python version fields, When planned, Then the scope is rejected as ambiguous", () => {
  const manifest =
    '[project]\nname = "widget"\nversion = "1.2.0"\n\n[tool.poetry]\nversion = "1.1.0"\n';
  const result = planVersionUpdates(fixture([["pyproject.toml", manifest]]));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-ambiguous");
});

void test("[RR-010] Given a single Python project without a lock, When planned, Then only the manifest changes", () => {
  const manifest = '[project]\nname = "widget"\nversion = "1.2.0"\n';
  const result = planVersionUpdates(fixture([["pyproject.toml", manifest]]));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.files, [
    { path: "pyproject.toml", content: manifest.replace("1.2.0", "1.3.0") },
  ]);
});

void test("[RR-009] Given malformed single-package locks, When planning an update, Then reject the exact lock before returning edits", () => {
  const locks = [
    [
      "package-lock.json",
      '{"version":"1.2.0","lockfileVersion":4}',
      "layout-unsupported",
      /requires npm lockfile format/u,
    ],
    [
      "npm-shrinkwrap.json",
      '{"version":"1.2.0","lockfileVersion":1,"packages":{}}',
      "layout-unsupported",
      /format 1 must not contain/u,
    ],
    [
      "package-lock.json",
      '{"version":"1.2.0","lockfileVersion":2}',
      "version-divergent",
      /root version must match/u,
    ],
    [
      "npm-shrinkwrap.json",
      '{"version":"1.2.0","lockfileVersion":3,"packages":{"":{"version":"1.1.0"}}}',
      "version-divergent",
      /root version must match/u,
    ],
    ["bun.lock", '{"meta":"unterminated', "layout-unsupported", /must be valid JSON/u],
  ] as const;
  for (const [path, text, kind, detail] of locks) {
    const result = planVersionUpdates(
      fixture([
        ["package.json", npmManifest("1.2.0")],
        [path, text],
      ]),
    );
    assert.equal(result.ok, false, path);
    assert.equal(result.failure.kind, kind);
    assert.equal(result.failure.path, path);
    assert.match(result.failure.detail, detail);
    assert.equal("files" in result, false);
  }
});

void test("[RR-009] Given orphaned pnpm inputs, When inspecting the ecosystem directly, Then identify which file has no manifest", () => {
  for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml"]) {
    assert.throws(
      () =>
        planNodeEcosystem({
          paths: [file],
          read: (path) => (path === file ? "{}" : null),
          root: "",
          currentVersion: "1.2.0",
          nextVersion: "1.3.0",
        }),
      { path: file, message: /pnpm lockfile or workspace requires package/u },
    );
  }
});
