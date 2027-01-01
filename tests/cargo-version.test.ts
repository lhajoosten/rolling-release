import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cargoMemberPaths,
  readCargoContents,
  updateCargoVersions,
} from "../src/domain/versions/cargo-version.ts";

const plan = { currentVersion: "1.2.3", nextVersion: "2.0.0" };
const root = `[workspace]
members = ["crates/cli", "crates/core"]

[workspace.package]
version = "1.2.3"
`;
const cli = `[package]
name = "upkeep-cli"
version.workspace = true

[target.'cfg(unix)'.build-dependencies.renamed]
package = "upkeep-core"
path = "../core"
version = '^1.2.3' # keep
`;
const core = `package = { name = "upkeep-core", version.workspace = true }
`;
const lock = `version = 4

[[package]]
name = "upkeep-cli"
version = "1.2.3"
dependencies = [
 "upkeep-core 1.2.3",
 "upkeep-core 1.2.3 (registry+https://github.com/rust-lang/crates.io-index)",
]

[[package]]
name = "upkeep-core"
version = "1.2.3"

[[package]]
name = "upkeep-core"
version = "1.2.3"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "abcdef"
`;
const workspace = {
  "Cargo.toml": root,
  "crates/cli/Cargo.toml": cli,
  "crates/core/Cargo.toml": core,
  "Cargo.lock": lock,
} as const;
const trackedCargoFiles: Record<string, string> = { ...workspace };

const readTrackedCargoFile = async (path: string): Promise<string | null> =>
  trackedCargoFiles[path] ?? null;

void test("Cargo edits aliased target path requirements and only local lockfile versions and references", () => {
  const cargo = updateCargoVersions(workspace, plan);
  assert.deepEqual(cargo?.files, [
    { path: "Cargo.toml", before: root, after: root.replace("1.2.3", "2.0.0") },
    { path: "crates/cli/Cargo.toml", before: cli, after: cli.replace("^1.2.3", "^2.0.0") },
    {
      path: "Cargo.lock",
      before: lock,
      after: lock
        .replace(/version = "1\.2\.3"(?=\ndependencies|\n\n)/gu, 'version = "2.0.0"')
        .replace('"upkeep-core 1.2.3"', '"upkeep-core 2.0.0"'),
    },
  ]);
});

void test("Cargo reads tracked member contents through the injected getter", async () => {
  assert.deepEqual(Object.keys(await readCargoContents(readTrackedCargoFile)), [
    "Cargo.toml",
    "Cargo.lock",
    "crates/cli/Cargo.toml",
    "crates/core/Cargo.toml",
  ]);
  assert.deepEqual(await readCargoContents(async () => null), {});
  assert.deepEqual(cargoMemberPaths(root), ["crates/cli/Cargo.toml", "crates/core/Cargo.toml"]);
  assert.throws(() => cargoMemberPaths("not toml"), /Cargo.toml must be valid TOML/u);
});

void test("Cargo rejects unmanaged paths, stale requirements and external version collisions", () => {
  assert.throws(
    () =>
      updateCargoVersions(
        { ...workspace, "crates/cli/Cargo.toml": cli.replace("^1.2.3", "^1.2.2") },
        plan,
      ),
    /needs a simple version requirement matching 1.2.3/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "crates/cli/Cargo.toml": cli.replace('path = "../core"', 'path = "../../../core"'),
        },
        plan,
      ),
    /must point to an explicitly managed package with a matching name/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "Cargo.lock": lock.replace(/version = "1\.2\.3"(?=\nsource)/u, 'version = "2.0.0"'),
        },
        plan,
      ),
    /already resolves an external upkeep-core at the proposed version 2.0.0/u,
  );
});

void test("Cargo supports a single package and explicit member selection", () => {
  const single = 'package = { name = "widget", version = "1.2.3" }\n';
  const result = updateCargoVersions({ "Cargo.toml": single }, plan);
  assert.deepEqual(result?.files, [
    { path: "Cargo.toml", before: single, after: single.replace("1.2.3", "2.0.0") },
  ]);
  assert.equal(updateCargoVersions({ "Cargo.toml": null }, plan), null);
  assert.throws(
    () =>
      updateCargoVersions({ ...workspace, "crates/core/Cargo.toml": null }, plan, [
        "Cargo.toml",
        "crates/cli/Cargo.toml",
        "crates/core/Cargo.toml",
      ]),
    /provide the tracked member manifest crates\/core\/Cargo.toml/u,
  );
});

void test("Cargo rejects unsupported workspace and package layouts", () => {
  for (const [source, message] of [
    ["workspace = 3\n", /workspace must be a TOML table/u],
    ['[workspace]\nmembers = "crates/*"\n', /bounded explicit workspace.members/u],
    [
      '[workspace]\nmembers = ["crates/cli"]\nexclude = ["crates/core"]\n',
      /bounded explicit workspace.members/u,
    ],
    ["[workspace]\nmembers = [1]\n", /directory names/u],
    ['[workspace]\nmembers = ["crates/cli", "crates/cli"]\n', /must be unique/u],
    [
      `[workspace]\nmembers = [${Array.from({ length: 26 }, (_, index) => `"crates/${index}"`).join(", ")}]\n`,
      /bounded explicit workspace.members/u,
    ],
    [
      '[workspace]\nmembers = []\n\n[workspace.package]\nversion = "1.2.3"\n',
      /at least one package/u,
    ],
  ] as const)
    assert.throws(() => updateCargoVersions({ "Cargo.toml": source }, plan), message, source);

  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "crates/core/Cargo.toml": 'package = { name = "bad name", version.workspace = true }\n',
        },
        plan,
      ),
    /requires a static package.name/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        { ...workspace, "crates/core/Cargo.toml": core.replace("upkeep-core", "upkeep-cli") },
        plan,
      ),
    /workspace package name upkeep-cli is ambiguous/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "Cargo.toml": `${root}\n[patch.crates-io]\nwidget = { path = "crates/core" }\n`,
        },
        plan,
      ),
    /uses Cargo patch or replace overrides/u,
  );
});

void test("Cargo validates dependency records, paths and version requirements", () => {
  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "crates/cli/Cargo.toml": cli.replace(
            'package = "upkeep-core"\npath = "../core"\nversion = \'^1.2.3\' # keep',
            'package = "upkeep-core"\npath = "/absolute"\nversion = \'^1.2.3\'',
          ),
        },
        plan,
      ),
    /needs a relative path to a managed workspace package/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "crates/cli/Cargo.toml": cli.replace("^1.2.3", "1.2"),
        },
        plan,
      ),
    /needs a simple version requirement/u,
  );
  const directManifest =
    '[package]\nname = "upkeep-cli"\nversion.workspace = true\n\n[dependencies]\nupkeep-core = { path = "../core" }\nexternal = "1.2.3"\n';
  const direct = updateCargoVersions(
    { ...workspace, "crates/cli/Cargo.toml": directManifest },
    plan,
  );
  assert.deepEqual(
    direct?.files.map((file) => file.path),
    ["Cargo.toml", "Cargo.lock"],
  );
  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "crates/cli/Cargo.toml": directManifest.replace(
            'upkeep-core = { path = "../core" }',
            'upkeep-core = { path = "../core", version = 1 }',
          ),
        },
        plan,
      ),
    /needs a simple version requirement/u,
  );
  assert.throws(
    () => updateCargoVersions({ "Cargo.toml": "[tool]\n" }, plan),
    /captured current version/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        {
          "Cargo.toml":
            'package = { name = "widget", version = "1.2.3" }\n[dependencies]\nlocal = { path = "." }\n',
        },
        plan,
      ),
    /must point to an explicitly managed package/u,
  );
  assert.deepEqual(
    updateCargoVersions(
      { "Cargo.toml": 'package = { name = "widget", version = "1.2.3" }\n' },
      { currentVersion: "1.2.3", nextVersion: null },
    )?.files,
    [
      {
        path: "Cargo.toml",
        before: 'package = { name = "widget", version = "1.2.3" }\n',
        after: 'package = { name = "widget", version = "1.2.3" }\n',
      },
    ],
  );
});

void test("Cargo lock validation rejects invalid and incomplete entries but ignores unmanaged packages", () => {
  for (const [contents, message] of [
    [lock.replace("version = 4", "version = 2"), /format 3 or 4/u],
    ["version = 4\n", /format 3 or 4/u],
    [
      lock.replace('name = "upkeep-cli"\nversion = "1.2.3"', 'name = 3\nversion = "1.2.3"'),
      /invalid package entry/u,
    ],
    [
      lock.replace('[[package]]\nname = "upkeep-core"\nversion = "1.2.3"\n\n', ""),
      /missing managed local packages/u,
    ],
  ] as const)
    assert.throws(
      () => updateCargoVersions({ ...workspace, "Cargo.lock": contents }, plan),
      message,
      contents,
    );
  const withExternal = `${lock}\n[[package]]\nname = "external"\nversion = "9.9.9"\n`;
  assert.ok(updateCargoVersions({ ...workspace, "Cargo.lock": withExternal }, plan));
  const multiline = lock.replace(
    'name = "upkeep-cli"\nversion = "1.2.3"',
    'name = "upkeep-cli"\nversion = """1.2.3"""',
  );
  assert.equal(
    updateCargoVersions({ ...workspace, "Cargo.lock": multiline }, plan)?.files.at(-1)?.after,
    multiline
      .replace(/version = """1\.2\.3"""/u, 'version = """2.0.0"""')
      .replace(/version = "1\.2\.3"(?=\ndependencies|\n\n)/gu, 'version = "2.0.0"')
      .replace('"upkeep-core 1.2.3"', '"upkeep-core 2.0.0"'),
  );
});

void test("Cargo rejects independent versions, undiscovered workspace members, and stale lockfiles", () => {
  assert.throws(
    () =>
      updateCargoVersions(
        {
          ...workspace,
          "crates/core/Cargo.toml": core.replace("version.workspace = true", 'version = "1.2.3"'),
        },
        plan,
      ),
    /must inherit the shared workspace version/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        { ...workspace, "Cargo.toml": root.replace("crates/core", "crates/*") },
        plan,
      ),
    /explicit repository-relative workspace member directories/u,
  );
  assert.throws(
    () =>
      updateCargoVersions(
        { ...workspace, "Cargo.lock": lock.replace('version = "1.2.3"', 'version = "1.2.2"') },
        plan,
      ),
    /needs one local upkeep-cli entry at 1.2.3/u,
  );
});
