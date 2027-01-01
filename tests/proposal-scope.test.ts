import assert from "node:assert/strict";
import { test } from "node:test";

import { planNodeEcosystem } from "../src/domain/proposal/node-ecosystem.ts";
import { VersionScopeError, planVersionUpdates } from "../src/domain/proposal/version-files.ts";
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
const pyproject = (name: string, version: string) =>
  `[project]\nname = "${name}"\nversion = "${version}"\n`;
const cargo = (version: string) => `package = { name = "widget", version = "${version}" }\n`;

void test("[RR-012] Given a mixed-language repository, When planned, Then every ecosystem shares one version scope", () => {
  const result = planVersionUpdates(
    fixture(
      [
        ["package.json", npmManifest("1.2.0")],
        ["backend/pyproject.toml", pyproject("backend", "1.2.0")],
        ["rust/Cargo.toml", cargo("1.2.0")],
      ],
      { directories: { python: "backend", cargo: "rust" } },
    ),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: "", python: "backend", cargo: "rust" });
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["backend/pyproject.toml", "package.json", "rust/Cargo.toml"],
  );
  for (const file of result.files) assert.ok(file.content.includes("1.3.0"), file.path);
});

void test("[RR-012] Given a repository without version manifests, When planned, Then the scope is empty for changelog-only releases", () => {
  const result = planVersionUpdates(
    fixture([
      ["README.md", "# image-only\n"],
      ["Dockerfile", "FROM scratch\n"],
    ]),
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: null, python: null, cargo: null });
  assert.deepEqual(result.files, []);
});

void test("[RR-012] Given ecosystems at different versions, When planned, Then no partial update is produced", () => {
  const result = planVersionUpdates(
    fixture([
      ["package.json", npmManifest("1.2.0")],
      ["pyproject.toml", pyproject("widget", "1.1.0")],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-divergent");
  assert.equal(result.failure.path, "pyproject.toml");
});

void test("[RR-012] Given disagreeing bootstrap versions, When planned, Then the scope is rejected as ambiguous", () => {
  const result = planVersionUpdates(
    fixture(
      [
        ["package.json", npmManifest("0.0.0")],
        ["pyproject.toml", pyproject("widget", "0.1.0")],
      ],
      { currentVersion: null },
    ),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-ambiguous");
});

void test("[RR-012] Given agreeing bootstrap versions, When planned, Then every ecosystem updates together", () => {
  const result = planVersionUpdates(
    fixture(
      [
        ["package.json", npmManifest("0.1.0")],
        ["Cargo.toml", cargo("0.1.0")],
      ],
      { currentVersion: null },
    ),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["Cargo.toml", "package.json"],
  );
  for (const file of result.files) assert.ok(file.content.includes("1.3.0"), file.path);
});

void test("[RR-012] Given a configured scope root without a manifest, When planned, Then the scope is rejected", () => {
  const result = planVersionUpdates(
    fixture([["package.json", npmManifest("1.2.0")]], { directories: { python: "backend" } }),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "manifest-missing");
  assert.equal(result.failure.path, "backend/pyproject.toml");
});

void test("[RR-012] Given identical mixed inputs in different orders, When planned repeatedly, Then the output is identical", () => {
  const files: readonly (readonly [string, string])[] = [
    ["package.json", npmManifest("1.2.0")],
    ["backend/pyproject.toml", pyproject("backend", "1.2.0")],
    ["rust/Cargo.toml", cargo("1.2.0")],
  ];
  const directories = { python: "backend", cargo: "rust" };
  const first = planVersionUpdates(fixture(files, { directories }));
  const reversed = planVersionUpdates(
    fixture(files.toReversed(), {
      directories,
      paths: files.map(([path]) => path).toReversed(),
    }),
  );

  assert.deepEqual(first, reversed);
  assert.deepEqual(first, planVersionUpdates(fixture(files, { directories })));
});

void test("[RR-009] Missing manifest diagnostics name the lockfile without revealing its contents", () => {
  for (const lock of ["package-lock.json", "npm-shrinkwrap.json"]) {
    const marker = "synthetic-lock-body-must-not-be-printed";
    const result = planVersionUpdates(fixture([[lock, marker]]));
    assert.equal(result.ok, false);
    if (result.ok) assert.fail();
    assert.equal(JSON.stringify(result).includes(marker), false);
    assert.equal(result.failure.path, "package.json");
    assert.throws(
      () =>
        planNodeEcosystem({
          root: "app",
          read: (path) => (path === "app/" + lock ? marker : null),
          paths: ["app/" + lock],
          currentVersion: "1.2.0",
          nextVersion: "1.3.0",
        }),
      (error: unknown) => error instanceof VersionScopeError && error.path === "app/" + lock,
    );
  }
});
