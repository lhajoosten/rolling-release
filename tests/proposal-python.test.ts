import assert from "node:assert/strict";
import { test } from "node:test";

import { planVersionUpdates, poetryContentHash } from "../src/domain/proposal/version-files.ts";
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

void test("[RR-010] Given a single uv project, When planned, Then pyproject and uv.lock update together", () => {
  const manifest = `[project]
name = "widget"
version = "1.2.0"
requires-python = ">=3.12"
dependencies = []
`;
  const lock = `version = 1
revision = 1
requires-python = ">=3.12"

[[package]]
name = "widget"
version = "1.2.0"
source = { editable = "." }
`;
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", manifest],
      ["uv.lock", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: null, python: "", cargo: null });
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["pyproject.toml", "uv.lock"],
  );
  assert.equal(
    result.files.find((file) => file.path === "pyproject.toml")?.content,
    manifest.replace('version = "1.2.0"', 'version = "1.3.0"'),
  );
  assert.equal(
    result.files.find((file) => file.path === "uv.lock")?.content,
    lock.replace('version = "1.2.0"', 'version = "1.3.0"'),
  );
});

void test("[RR-010] Given a Poetry content hash, When computed, Then it matches the frozen real-Poetry contract", () => {
  // These literals were produced by real Poetry 2.1.3 against these manifests.
  const first = `[tool.poetry]
name = "poetry-check-root"
version = "1.2.3"
description = "fixture"
authors = ["Test <test@example.invalid>"]

[tool.poetry.dependencies]
python = ">=3.10"
alpha-check = { path = "packages/alpha", develop = true }
`;
  const second = `[project]
name = "poetry-check-root"
version = "1.5.0" # note 1.5.0
requires-python = ">=3.10"
dependencies = ["alpha-check>=1.5.0"]
[tool.poetry.dependencies]
alpha-check = { path = "packages/alpha", develop = true }
`;
  assert.notEqual(poetryContentHash(first), "");
  assert.equal(
    poetryContentHash(first),
    "515d16e3f1bd91dd9e865acd5cdfb72a95396525be2e9060d1a978274e439a84",
  );
  assert.equal(
    poetryContentHash(second),
    "f65b4b836caadf25e03d71bc2dbdc82b0cc6cb6d7f1df8ce2f77acea76e18ba9",
  );
});

void test("[RR-010] Given a single Poetry project, When planned, Then the manifest updates and the lock stays valid", () => {
  const manifest = `[tool.poetry]
name = "widget"
version = "1.2.0"
description = "fixture"
authors = ["Test <test@example.invalid>"]

[tool.poetry.dependencies]
python = ">=3.12"
`;
  const lock = `[[package]]
name = "widget"
version = "1.2.0"

[metadata]
lock-version = "2.1"
python-versions = ">=3.12"
content-hash = "${poetryContentHash(manifest)}"
`;
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", manifest],
      ["poetry.lock", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  // The frozen V1 contract updates path-project members and the content hash;
  // the version is not part of the hash inputs, so a member-less lock is untouched.
  // Real Poetry 2.1.3 `check --lock` accepts this state (verified in integration).
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["pyproject.toml"],
  );
  assert.equal(
    result.files.find((file) => file.path === "pyproject.toml")?.content,
    manifest.replace('version = "1.2.0"', 'version = "1.3.0"'),
  );
});

void test("[RR-010] Given a uv shared workspace, When planned, Then members, requirements and lock update", () => {
  const rootManifest = `[tool.uv.workspace]
members = ["packages/*"]

[dependency-groups]
dev = ["beta>=1.2.0", "other==1.2.0"] # retain 1.2.0

[tool.uv.sources]
beta = { workspace = true }
`;
  const alpha = `[project]
name = "alpha"
version = "1.2.0"
`;
  const beta = `[project]
name = "beta"
version = "1.2.0"
`;
  const lock = `version = 1

[[package]]
name = "alpha"
version = "1.2.0"
source = { editable = "packages/alpha" }

[[package]]
name = "beta"
version = "1.2.0"
source = { editable = "packages/beta" }
`;
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", rootManifest],
      ["packages/alpha/pyproject.toml", alpha],
      ["packages/beta/pyproject.toml", beta],
      ["uv.lock", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["packages/alpha/pyproject.toml", "packages/beta/pyproject.toml", "pyproject.toml", "uv.lock"],
  );
  assert.equal(
    result.files.find((file) => file.path === "pyproject.toml")?.content,
    rootManifest.replace('"beta>=1.2.0"', '"beta>=1.3.0"'),
  );
  assert.match(
    result.files.find((file) => file.path === "packages/alpha/pyproject.toml")?.content ?? "",
    /version = "1\.3\.0"/u,
  );
  assert.equal(
    result.files.find((file) => file.path === "uv.lock")?.content,
    lock.replaceAll('version = "1.2.0"', 'version = "1.3.0"'),
  );
});

void test("[RR-010] Given a uv workspace with inherited sources, When planned, Then only sourced local requirements change", () => {
  const rootManifest = `[tool.uv.workspace]
members = ["packages/*"]

[tool.uv.sources]
BETA = { workspace = true }
`;
  const alpha = `[project]
name = "alpha"
version = "1.2.0" # keep 1.2.0 note
dependencies = ["beta>=1.2.0", "other==1.2.0"]
`;
  const beta = `[project]
name = "beta"
version = "1.2.0"
`;
  const lock = `version = 1

[[package]]
name = "alpha"
version = "1.2.0"
source = { editable = "packages/alpha" }

[package.metadata]
requires-dist = [{ name = "beta", editable = "packages/beta", specifier = ">=1.2.0" }, { name = "other", specifier = "==1.2.0" }]

[[package]]
name = "beta"
version = "1.2.0"
source = { editable = "packages/beta" }

[[package]]
name = "beta"
version = "1.2.0"
source = { registry = "https://example.invalid" }
`;
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", rootManifest],
      ["packages/alpha/pyproject.toml", alpha],
      ["packages/beta/pyproject.toml", beta],
      ["uv.lock", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const updatedAlpha = result.files.find((file) => file.path === "packages/alpha/pyproject.toml");
  const updatedLock = result.files.find((file) => file.path === "uv.lock");
  assert.ok(updatedAlpha && updatedLock);
  assert.equal(
    updatedAlpha.content,
    alpha
      .replace('version = "1.2.0" # keep 1.2.0 note', 'version = "1.3.0" # keep 1.2.0 note')
      .replace('"beta>=1.2.0"', '"beta>=1.3.0"'),
  );
  assert.ok(updatedLock.content.includes('specifier = ">=1.3.0"'));
  assert.ok(updatedLock.content.includes('name = "other", specifier = "==1.2.0"'));
  assert.ok(updatedLock.content.includes('name = "beta"\nversion = "1.2.0"\nsource = { registry'));
});

void test("[RR-010] Given ambiguous uv workspace sources, When planned, Then the scope is rejected", () => {
  const rootManifest = `[tool.uv.workspace]
members = ["packages/*"]

[tool.uv.sources]
beta = [{ workspace = true }, { index = "external" }]
`;
  const alpha = `[project]
name = "alpha"
version = "1.2.0"
dependencies = ["beta>=1.2.0"]
`;
  const beta = `[project]
name = "beta"
version = "1.2.0"
`;
  const lock = `version = 1

[[package]]
name = "alpha"
version = "1.2.0"
source = { editable = "packages/alpha" }

[[package]]
name = "beta"
version = "1.2.0"
source = { editable = "packages/beta" }
`;
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", rootManifest],
      ["packages/alpha/pyproject.toml", alpha],
      ["packages/beta/pyproject.toml", beta],
      ["uv.lock", lock],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-ambiguous");
});

void test("[RR-010] Given a Poetry path workspace, When planned, Then members and lock update and stale hashes block", () => {
  const manifest = `[tool.poetry]
name = "poetry-check-root"
version = "1.2.0"
description = "fixture"
authors = ["Test <test@example.invalid>"]

[tool.poetry.dependencies]
python = ">=3.10"
alpha-check = { path = "packages/alpha", develop = true }
`;
  const member = `[tool.poetry]
name = "alpha-check"
version = "1.2.0"
`;
  const lock = `[[package]]
name = "alpha-check"
version = "1.2.0"

[package.source]
type = "directory"
url = "packages/alpha"

[metadata]
lock-version = "2.1"
content-hash = "${poetryContentHash(manifest)}"
`;
  const files: readonly (readonly [string, string])[] = [
    ["pyproject.toml", manifest],
    ["packages/alpha/pyproject.toml", member],
    ["poetry.lock", lock],
  ];

  const result = planVersionUpdates(fixture(files));
  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok)
    assert.equal(
      result.files.find((file) => file.path === "poetry.lock")?.content,
      lock.replace('version = "1.2.0"', 'version = "1.3.0"'),
    );

  const stale = planVersionUpdates(
    fixture(
      files.map(
        ([path, content]) =>
          [path, content.replace(poetryContentHash(manifest), "0".repeat(64))] as const,
      ),
    ),
  );
  assert.equal(stale.ok, false);
  if (stale.ok) return;
  assert.equal(stale.failure.kind, "version-divergent");
  assert.equal(stale.failure.path, "poetry.lock");
});

void test("[RR-010] Given a Poetry project with PEP 621 requirements, When planned, Then requirements and content hash update", () => {
  const manifest = `[project]
name = "poetry-check-root"
version = "1.2.0" # note 1.2.0
requires-python = ">=3.10"
dependencies = ["alpha-check>=1.2.0"]

[tool.poetry.dependencies]
alpha-check = { path = "packages/alpha", develop = true }
`;
  const member = `[tool.poetry]
name = "alpha-check"
version = "1.2.0"
description = "fixture"
authors = ["Test <test@example.invalid>"]
`;
  const lock = `# This file is automatically @generated by Poetry 2.1.3 and should not be changed by hand.

[[package]]
name = "alpha-check"
version = "1.2.0"
description = "fixture"
optional = false
python-versions = "*"
groups = ["main"]
files = []
develop = true

[package.source]
type = "directory"
url = "packages/alpha"

[[package]]
name = "alpha-check"
version = "1.2.0"
source = { type = "legacy", url = "https://example.invalid" }

[metadata]
lock-version = "2.1"
python-versions = ">=3.10"
content-hash = "${poetryContentHash(manifest)}"
`;
  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", manifest],
      ["packages/alpha/pyproject.toml", member],
      ["poetry.lock", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const updatedManifest = result.files.find((file) => file.path === "pyproject.toml");
  const updatedLock = result.files.find((file) => file.path === "poetry.lock");
  assert.ok(updatedManifest && updatedLock);
  assert.equal(
    updatedManifest.content,
    manifest
      .replace('version = "1.2.0" # note 1.2.0', 'version = "1.3.0" # note 1.2.0')
      .replace('"alpha-check>=1.2.0"', '"alpha-check>=1.3.0"'),
  );
  assert.ok(
    updatedLock.content.includes(
      'name = "alpha-check"\nversion = "1.2.0"\nsource = { type = "legacy"',
    ),
  );
  assert.ok(updatedLock.content.includes('name = "alpha-check"\nversion = "1.3.0"\ndescription'));
  const updatedManifestSource = updatedManifest.content;
  assert.ok(
    updatedLock.content.includes(`content-hash = "${poetryContentHash(updatedManifestSource)}"`),
  );
});

void test("[RR-010] Given a dynamic Python version, When planned, Then the scope is rejected", () => {
  const manifest = `[project]
name = "widget"
dynamic = ["version"]
`;
  const result = planVersionUpdates(fixture([["pyproject.toml", manifest]]));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
});

void test("[RR-010] Given a divergent Python version, When planned, Then the scope is rejected", () => {
  const manifest = `[project]
name = "widget"
version = "1.1.0"
`;
  const result = planVersionUpdates(fixture([["pyproject.toml", manifest]]));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-divergent");
  assert.equal(result.failure.path, "pyproject.toml");
});

void test("[RR-010] Given a nested Python root, When planned, Then only the configured scope updates", () => {
  const manifest = `[project]
name = "backend"
version = "1.2.0"
`;
  const result = planVersionUpdates(
    fixture([["backend/pyproject.toml", manifest]], { directories: { python: "backend" } }),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: null, python: "backend", cargo: null });
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["backend/pyproject.toml"],
  );
});

void test("[RR-010] Given a uv workspace without uv.lock or combined with Poetry, When planned, Then the scope is rejected", () => {
  const workspaceManifest = `[tool.uv.workspace]
members = ["packages/*"]
`;
  const member = `[project]
name = "alpha"
version = "1.2.0"
`;
  const missingLock = planVersionUpdates(
    fixture([
      ["pyproject.toml", workspaceManifest],
      ["packages/alpha/pyproject.toml", member],
    ]),
  );
  assert.equal(missingLock.ok, false);
  if (missingLock.ok) return;
  assert.equal(missingLock.failure.kind, "layout-unsupported");

  const poetryLock = `[[package]]
name = "alpha"
version = "1.2.0"

[metadata]
lock-version = "2.1"
content-hash = "${"0".repeat(64)}"
`;
  const combined = planVersionUpdates(
    fixture([
      ["pyproject.toml", workspaceManifest],
      ["packages/alpha/pyproject.toml", member],
      ["poetry.lock", poetryLock],
    ]),
  );
  assert.equal(combined.ok, false);
  if (combined.ok) return;
  assert.equal(combined.failure.kind, "layout-unsupported");
});

void test("[RR-010] Given simultaneous uv and Poetry lockfiles, When planned, Then the ambiguous layout is rejected", () => {
  const manifest = `[project]
name = "widget"
version = "1.2.0"
requires-python = ">=3.12"
dependencies = []

[tool.poetry]
name = "widget"
version = "1.2.0"
description = "fixture"
authors = ["Test <test@example.invalid>"]

[tool.poetry.dependencies]
python = ">=3.12"
`;
  const uvLock = `version = 1
revision = 1
requires-python = ">=3.12"

[[package]]
name = "widget"
version = "1.2.0"
source = { editable = "." }
`;
  const poetryLock = `[[package]]
name = "widget"
version = "1.2.0"

[metadata]
lock-version = "2.1"
python-versions = ">=3.12"
content-hash = "${poetryContentHash(manifest)}"
`;

  const result = planVersionUpdates(
    fixture([
      ["pyproject.toml", manifest],
      ["uv.lock", uvLock],
      ["poetry.lock", poetryLock],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
  assert.equal(result.failure.path, "poetry.lock");
});

void test("[RR-010] Given an unsupported Poetry lock or conditional path dependency, When planned, Then the scope is rejected", () => {
  const manifest = `[tool.poetry]
name = "widget"
version = "1.2.0"
`;
  const wrongLockVersion = `[[package]]
name = "widget"
version = "1.2.0"

[metadata]
lock-version = "2.0"
content-hash = "${poetryContentHash(manifest)}"
`;
  const unsupported = planVersionUpdates(
    fixture([
      ["pyproject.toml", manifest],
      ["poetry.lock", wrongLockVersion],
    ]),
  );
  assert.equal(unsupported.ok, false);
  if (unsupported.ok) return;
  assert.equal(unsupported.failure.kind, "layout-unsupported");

  const conditional = `[tool.poetry]
name = "widget"
version = "1.2.0"

[tool.poetry.dependencies]
alpha-check = [{ path = "packages/alpha" }, { version = "^1.2.0" }]
`;
  const conditionalLock = `[[package]]
name = "alpha-check"
version = "1.2.0"

[metadata]
lock-version = "2.1"
content-hash = "${poetryContentHash(conditional)}"
`;
  const rejected = planVersionUpdates(
    fixture([
      ["pyproject.toml", conditional],
      ["packages/alpha/pyproject.toml", '[tool.poetry]\nname = "alpha-check"\nversion = "1.2.0"\n'],
      ["poetry.lock", conditionalLock],
    ]),
  );
  assert.equal(rejected.ok, false);
  if (rejected.ok) return;
  assert.equal(rejected.failure.kind, "layout-unsupported");
});

void test("[RR-010] Given a uv.lock without pyproject, When planned, Then the layout is rejected", () => {
  const lock = `version = 1

[[package]]
name = "widget"
version = "1.2.0"
source = { editable = "." }
`;
  const result = planVersionUpdates(fixture([["uv.lock", lock]]));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
});
