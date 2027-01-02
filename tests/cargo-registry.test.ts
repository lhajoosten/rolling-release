import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { validateNativeEcosystems } from "../src/adapters/proposal-native.ts";
import { seedCargoRegistry } from "../src/adapters/cargo-registry.ts";

const registry = "index.crates.io-1949cf8c6b5b557f";
const archive = "cache/" + registry + "/cap-std-3.4.5.crate";
const index = "index/" + registry + "/.cache/ca/p-/cap-std";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const digest = sha(sha("crate") + "  " + archive + "\n" + sha("metadata") + "  " + index + "\n");

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "cargo-fixture-"));
  const source = join(root, "registry");
  const home = join(root, "clean");
  const env = { ROLLING_RELEASE_CARGO_REGISTRY: source, ROLLING_RELEASE_CARGO_SHA256: digest };
  for (const [path, body] of Object.entries({
    [archive]: "crate",
    [index]: "metadata",
    ["index/" + registry + "/config.json"]: "untrusted",
    "src/unpacked": "changed",
  })) {
    await mkdir(dirname(join(source, path)), { recursive: true });
    await writeFile(join(source, path), body);
  }
  await writeFile(join(root, "credentials.toml"), "fixture");
  return { source, home, env, cleanup: () => rm(root, { recursive: true, force: true }) };
}

void test("Cargo seeds only approved sparse metadata and archives in a disposable home", async (t) => {
  const { env, source, home, cleanup } = await fixture();
  t.after(cleanup);
  await seedCargoRegistry(env, home, []);
  const target = join(home, "cargo", "registry");
  assert.equal(await readFile(join(target, index), "utf8"), "metadata");
  assert.equal(await readFile(join(target, archive), "utf8"), "crate");
  assert.doesNotMatch(
    await readFile(join(target, "index", registry, "config.json"), "utf8"),
    /untrusted/u,
  );
  await assert.rejects(access(join(target, "src")));
  await assert.rejects(access(join(home, "cargo", "credentials.toml")));
  await writeFile(join(target, archive), "mutated");
  assert.equal(await readFile(join(source, archive), "utf8"), "crate");
});

void test("Cargo rejects a missing pin, project overrides, changed bytes and links before execution", async (t) => {
  const { env, source, home, cleanup } = await fixture();
  t.after(cleanup);
  const invalid = /Invalid offline Cargo registry seed/u;
  await assert.rejects(
    seedCargoRegistry({ ROLLING_RELEASE_CARGO_REGISTRY: source }, home, []),
    invalid,
  );
  await assert.rejects(
    seedCargoRegistry({ ROLLING_RELEASE_CARGO_SHA256: digest }, home, []),
    invalid,
  );
  for (const path of [".cargo/config", "nested/.cargo/config.toml"])
    await assert.rejects(seedCargoRegistry(env, home, [path]), invalid);
  await writeFile(join(source, index), "changed");
  await assert.rejects(seedCargoRegistry(env, home, []), invalid);
  await symlink(join(source, index), join(source, archive + ".crate"));
  await assert.rejects(seedCargoRegistry(env, home, []), invalid);
});

void test("Locked Cargo validation consumes the seed offline and discards its private home", async (t) => {
  const { env, home, cleanup } = await fixture();
  t.after(cleanup);
  await mkdir(home);
  const marker = join(home, "observed");
  await writeFile(
    join(home, "cargo"),
    `#!/bin/sh
set -eu
test "$*" = "metadata --locked --offline --format-version 1"
test -f "$CARGO_HOME/registry/${archive}"
test -f "$CARGO_HOME/registry/${index}"
test -z "\${ROLLING_RELEASE_CARGO_REGISTRY-}"
test -z "\${CARGO_REGISTRY_TOKEN-}"
printf '%s' "$CARGO_HOME" > observed
`,
    { mode: 0o700 },
  );
  const result = await validateNativeEcosystems({
    root: home,
    scope: { node: null, python: null, cargo: "" },
    files: ["Cargo.toml", "Cargo.lock"],
    pythonFlavor: "uv",
    environment: { ...env, PATH: home, CARGO_REGISTRY_TOKEN: "fixture" },
  });
  assert.equal(result[0]?.ok, true);
  const disposable = await readFile(marker, "utf8");
  await assert.rejects(access(disposable));
});
