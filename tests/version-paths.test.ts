import assert from "node:assert/strict";
import test from "node:test";
import {
  isCargoManifest,
  maxCargoMembers,
  parseVersionDirectories,
} from "../src/domain/versions/version-paths.ts";

void test("parses bounded safe version directories", () => {
  assert.deepEqual(parseVersionDirectories({}), {});
  assert.deepEqual(
    parseVersionDirectories({ node: "frontend", python: "backend/api", cargo: "engine" }),
    { node: "frontend", python: "backend/api", cargo: "engine" },
  );
  assert.equal(maxCargoMembers, 25);
  for (const path of ["Cargo.toml", "crates/core/Cargo.toml", "a/B-C_1/Cargo.toml"])
    assert.equal(isCargoManifest(path), true, path);
  for (const path of ["Cargo.lock", "crates/*/Cargo.toml", "/Cargo.toml", "a//Cargo.toml"])
    assert.equal(isCargoManifest(path), false, path);
  assert.equal(isCargoManifest(`${"a".repeat(510)}/Cargo.toml`), false);
});

void test("rejects malformed configuration and unsafe version directories", () => {
  for (const value of [null, [], { rust: "native" }, { node: 42 }, { python: ["api"] }])
    assert.throws(() => parseVersionDirectories(value), /versionDirectories/u);
  for (const cargo of [
    "",
    "/abs",
    "../native",
    "a/../b",
    "./native",
    "x//y",
    "x/",
    "a/.Git/b",
    "C:\\path",
    "apps/*",
    "a\0b",
  ])
    assert.throws(() => parseVersionDirectories({ cargo }), /versionDirectories.cargo/u);
});
