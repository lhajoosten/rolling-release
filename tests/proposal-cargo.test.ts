import assert from "node:assert/strict";
import { test } from "node:test";

import { planVersionUpdates } from "../src/domain/proposal/version-files.ts";
import type { VersionFileInput } from "../src/domain/proposal/version-files.ts";

function fixture(
  files: readonly (readonly [string, string])[],
  overrides: Partial<VersionFileInput> = {},
): VersionFileInput {
  const contents = new Map(files);
  return {
    directories: {},
    currentVersion: "1.2.3",
    nextVersion: "1.3.0",
    read: (path) => contents.get(path) ?? null,
    paths: [...contents.keys()].toSorted(),
    ...overrides,
  };
}

const workspaceRoot = `[workspace]
members = ["crates/cli", "crates/core"]

[workspace.package]
version = "1.2.3"
`;
const cliManifest = `[package]
name = "upkeep-cli"
version.workspace = true

[target.'cfg(unix)'.build-dependencies.renamed]
package = "upkeep-core"
path = "../core"
version = '^1.2.3' # keep
`;
const coreManifest = `package = { name = "upkeep-core", version.workspace = true }
`;
const workspaceLock = `version = 4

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

void test("[RR-011] Given a Cargo workspace with inherited versions, When planned, Then manifests, requirements and lock update", () => {
  const result = planVersionUpdates(
    fixture([
      ["Cargo.toml", workspaceRoot],
      ["crates/cli/Cargo.toml", cliManifest],
      ["crates/core/Cargo.toml", coreManifest],
      ["Cargo.lock", workspaceLock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: null, python: null, cargo: "" });
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["Cargo.lock", "Cargo.toml", "crates/cli/Cargo.toml"],
  );
  assert.equal(
    result.files.find((file) => file.path === "Cargo.toml")?.content,
    workspaceRoot.replace('version = "1.2.3"', 'version = "1.3.0"'),
  );
  assert.equal(
    result.files.find((file) => file.path === "crates/cli/Cargo.toml")?.content,
    cliManifest.replace(`version = '^1.2.3' # keep`, `version = '^1.3.0' # keep`),
  );
  assert.equal(
    result.files.find((file) => file.path === "Cargo.lock")?.content,
    workspaceLock
      .replace(/version = "1\.2\.3"(?=\ndependencies|\n\n)/gu, 'version = "1.3.0"')
      .replace('"upkeep-core 1.2.3"', '"upkeep-core 1.3.0"'),
  );
  assert.ok(
    result.files
      .find((file) => file.path === "Cargo.lock")
      ?.content.includes(
        'source = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "abcdef"',
      ),
  );
});

void test("[RR-011] Given a single crate, When planned, Then the manifest and lock update together", () => {
  const manifest = 'package = { name = "widget", version = "1.2.3" }\n';
  const lock = `version = 4

[[package]]
name = "widget"
version = "1.2.3"
`;
  const result = planVersionUpdates(
    fixture([
      ["Cargo.toml", manifest],
      ["Cargo.lock", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["Cargo.lock", "Cargo.toml"],
  );
  assert.equal(
    result.files.find((file) => file.path === "Cargo.toml")?.content,
    manifest.replace("1.2.3", "1.3.0"),
  );
});

void test("[RR-011] Given a nested Cargo root, When planned, Then only the configured scope updates", () => {
  const manifest = 'package = { name = "widget", version = "1.2.3" }\n';
  const result = planVersionUpdates(
    fixture([["rust/Cargo.toml", manifest]], { directories: { cargo: "rust" } }),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: null, python: null, cargo: "rust" });
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["rust/Cargo.toml"],
  );
});

void test("[RR-011] Given a stale or divergent Cargo state, When planned, Then the scope is rejected", () => {
  const staleLock = planVersionUpdates(
    fixture([
      ["Cargo.toml", workspaceRoot],
      ["crates/cli/Cargo.toml", cliManifest],
      ["crates/core/Cargo.toml", coreManifest],
      [
        "Cargo.lock",
        workspaceLock.replace(
          'name = "upkeep-core"\nversion = "1.2.3"\n\n',
          'name = "upkeep-core"\nversion = "1.1.0"\n\n',
        ),
      ],
    ]),
  );
  assert.equal(staleLock.ok, false);
  if (staleLock.ok) return;
  assert.equal(staleLock.failure.kind, "version-divergent");
  assert.equal(staleLock.failure.path, "Cargo.lock");

  const divergentRoot = planVersionUpdates(
    fixture([
      ["Cargo.toml", workspaceRoot.replace('version = "1.2.3"', 'version = "1.1.0"')],
      ["crates/cli/Cargo.toml", cliManifest],
      ["crates/core/Cargo.toml", coreManifest],
      ["Cargo.lock", workspaceLock],
    ]),
  );
  assert.equal(divergentRoot.ok, false);
  if (divergentRoot.ok) return;
  assert.equal(divergentRoot.failure.kind, "version-divergent");
  assert.equal(divergentRoot.failure.path, "Cargo.toml");
});

void test("[RR-011] Given unsupported Cargo layouts, When planned, Then the scope is rejected", () => {
  const cases: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
    [
      "glob member pattern",
      [
        [
          "Cargo.toml",
          workspaceRoot.replace(
            'members = ["crates/cli", "crates/core"]',
            'members = ["crates/**"]',
          ),
        ],
        ["crates/cli/Cargo.toml", cliManifest],
        ["crates/core/Cargo.toml", coreManifest],
      ],
    ],
    [
      "missing declared member",
      [
        ["Cargo.toml", workspaceRoot],
        ["crates/cli/Cargo.toml", cliManifest],
      ],
    ],
    [
      "member overrides the inherited version",
      [
        ["Cargo.toml", workspaceRoot],
        ["crates/cli/Cargo.toml", '[package]\nname = "upkeep-cli"\nversion = "1.2.3"\n'],
        ["crates/core/Cargo.toml", coreManifest],
      ],
    ],
    [
      "workspace exclusions",
      [
        [
          "Cargo.toml",
          workspaceRoot.replace(
            'members = ["crates/cli", "crates/core"]',
            'members = ["crates/cli", "crates/core"]\nexclude = ["crates/hidden"]',
          ),
        ],
        ["crates/cli/Cargo.toml", cliManifest],
        ["crates/core/Cargo.toml", coreManifest],
      ],
    ],
  ];

  for (const [label, files] of cases) {
    const result = planVersionUpdates(fixture(files));
    assert.equal(result.ok, false, label);
    if (result.ok) return;
    assert.equal(result.failure.kind, "layout-unsupported", label);
  }
});

void test("[RR-011] Given no Cargo manifest, When planned, Then the Cargo scope is absent", () => {
  const result = planVersionUpdates(fixture([["README.md", "# crate\n"]]));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: null, python: null, cargo: null });
  assert.deepEqual(result.files, []);
});
