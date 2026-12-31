import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { mkdir, readFile, readdir, rename, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  proposalFixture,
  repository,
  type ProposalFixture,
  type FixtureOptions,
} from "../helpers/proposal-fixture.ts";

const cli =
  process.env.RR_TEST_PACKED_CLI ??
  fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));
const poetry = new URL("../fixtures/poetry/", import.meta.url);

async function fixture(options: FixtureOptions, run: (f: ProposalFixture) => Promise<void>) {
  const f = await proposalFixture({ versions: false, ...options });
  try {
    await run(f);
  } finally {
    await f.cleanup();
  }
}

function start(f: ProposalFixture, output: string, env = process.env) {
  let stop: (() => boolean) | undefined;
  const result = new Promise<{ code: number; body: string }>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [
        cli,
        "propose",
        "--repository",
        repository,
        "--root",
        f.root,
        "--evidence",
        f.evidencePath,
        "--output",
        output,
        "--json",
      ],
      { env, timeout: 45000 },
      (error, stdout, stderr) => {
        if (stderr || (error && error.code !== 1)) reject(new Error(stderr || error?.message));
        else resolve({ code: error ? 1 : 0, body: stdout });
      },
    );
    stop = () => child.kill("SIGTERM");
  });
  return { result, stop: () => stop?.() ?? false };
}

async function rejects(f: ProposalFixture, output: string, code: string, env = process.env) {
  const result = await start(f, output, env).result;
  assert.equal(result.code, 1, output);
  assert.equal(JSON.parse(result.body).blockers[0].code, code);
  assert.equal(existsSync(output), false);
}

// This is a timing barrier and environment probe, never native package verification.
async function barrier(f: ProposalFixture, name = "npm") {
  const marker = join(f.outputParent, "ready");
  const release = join(f.outputParent, "continue");
  const scratch = join(f.outputParent, "scratch");
  await mkdir(scratch);
  await writeFile(
    join(f.outputParent, name),
    `#!/bin/sh
set -eu
printf '%s\\n' "$HOME" > "${marker}"
while [ ! -e "${release}" ]; do sleep 0.02; done
`,
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    PATH: f.outputParent + ":" + process.env.PATH,
    HOME: f.outputParent,
    TMPDIR: scratch,
  };
  return { env, scratch, release, marker };
}

for (const event of ["moved", "detached", "redirect", "occupied", "interrupt", "home"] as const) {
  void test(`[RR-013] Given native validation in progress, When ${event} occurs, Then only an isolated current artifact can appear`, async (t) => {
    await fixture({ versions: true }, async (f) => {
      const { env, marker, release, scratch } = await barrier(f);
      const parent = join(f.outputParent, "out");
      const output = join(parent, "result");
      const other = join(f.outputParent, "alternate");
      await mkdir(parent);
      await mkdir(other);
      const began = performance.now();
      const ready = Promise.withResolvers<void>();
      const watcher = watch(f.outputParent, () => {
        if (existsSync(marker)) ready.resolve();
      });
      watcher.on("error", ready.reject);
      const pending = start(f, output, env);
      try {
        await Promise.race([
          ready.promise,
          pending.result.then(({ code }) => {
            throw new Error("Validation exited before readiness with code " + code);
          }),
        ]);
        assert.ok(existsSync(marker));
        t.diagnostic(
          "Validation reached barrier after " + Math.round(performance.now() - began) + " ms",
        );
        assert.equal(existsSync(output), false);
        if (event === "moved") f.git("commit", "--allow-empty", "-m", "fix: concurrent change");
        if (event === "detached") f.git("checkout", "--detach", "--quiet");
        if (event === "redirect") {
          await rename(parent, join(f.outputParent, "saved"));
          await symlink(other, parent, "dir");
        }
        if (event === "occupied") await mkdir(output);
        if (event === "interrupt") assert.equal(pending.stop(), true);
      } finally {
        watcher.close();
        await writeFile(release, "");
      }
      const result = await pending.result;
      if (event === "home") {
        assert.equal(result.code, 0, result.body);
        assert.notEqual((await readFile(marker, "utf8")).trim(), f.outputParent);
      } else {
        assert.equal(result.code, 1, event);
        const code = {
          moved: "PLAN_BLOCKED",
          detached: "PLAN_BLOCKED",
          redirect: "INPUT_UNSAFE",
          occupied: "OUTPUT_CONFLICT",
          interrupt: "GENERATION_CANCELLED",
        }[event];
        assert.equal(JSON.parse(result.body).blockers[0].code, code);
        if (event === "occupied") assert.deepEqual(await readdir(output), []);
        else assert.equal(existsSync(output), false);
        assert.deepEqual(await readdir(other), []);
      }
      assert.deepEqual(await readdir(scratch), []);
    });
  });
}

void test("[RR-013] Given a raw path, When traversal or Git internals are requested, Then resolution cannot erase the unsafe components", async () => {
  await fixture({}, async (f) => {
    await rejects(f, f.outputParent + "/base/../escape", "INPUT_UNSAFE");
    assert.equal(existsSync(join(f.outputParent, "escape")), false);
    await rejects(f, join(f.root, ".git", "output"), "INPUT_UNSAFE");
  });
});

void test("[RR-013] Given unchanged subtrees, When published, Then the source Git object metadata stays unchanged", async () => {
  await fixture({ executable: true }, async (f) => {
    const oid = f.git("rev-parse", "HEAD:tools");
    const path = join(f.root, ".git", "objects", oid.slice(0, 2), oid.slice(2));
    const before = await stat(path, { bigint: true });
    const result = await start(f, join(f.outputParent, "out")).result;
    assert.equal(result.code, 0, result.body);
    const after = await stat(path, { bigint: true });
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.equal(after.ctimeNs, before.ctimeNs);
  });
});

void test("[RR-009] Given duplicated workspace definitions, When parsed, Then ambiguous JSON keys block", async () => {
  await fixture(
    {
      files: [
        ["package.json", '{"name":"app","version":"1.2.3","workspaces":["a"],"workspaces":["b"]}'],
        ["a/package.json", '{"name":"a","version":"1.2.3"}'],
        ["b/package.json", '{"name":"b","version":"1.2.3"}'],
      ],
    },
    async (f) => rejects(f, join(f.outputParent, "out"), "LAYOUT_UNSUPPORTED"),
  );
});

for (const mode of ["missing", "extra"]) {
  void test(`[RR-009] Given ${mode} pnpm importer records, When planning, Then lock ownership blocks before edits`, async () => {
    await fixture(
      {
        files: [
          ["package.json", '{"name":"app","version":"1.2.3"}'],
          ["packages/lib/package.json", '{"name":"lib","version":"1.2.3"}'],
          ["pnpm-workspace.yaml", "packages: ['packages/*']\n"],
          [
            "pnpm-lock.yaml",
            "lockfileVersion: '9.0'\nimporters:\n  .: {}\n" +
              (mode === "extra"
                ? "  packages/lib: {}\n  orphan:\n    dependencies:\n      lib: {specifier: 1.2.3, version: 'link:../packages/lib'}\n"
                : ""),
          ],
        ],
      },
      async (f) => {
        const { env, release } = await barrier(f, "pnpm");
        await writeFile(release, "");
        await rejects(f, join(f.outputParent, "out"), "LAYOUT_UNSUPPORTED", env);
      },
    );
  });
}

async function poetryFiles(prefix = "") {
  const files: [string, string][] = [];
  for (const file of ["pyproject.toml", "poetry.lock", "localpkg/pyproject.toml"])
    files.push([prefix + file, await readFile(new URL(file, poetry), "utf8")]);
  return files;
}

for (const variant of ["missing dependency", "conditional", "nested group", "no lock"]) {
  void test(`[RR-010] Given Poetry with ${variant}, When planned, Then incomplete local updates block`, async () => {
    const files = await poetryFiles();
    const inputs = files
      .filter(([path]) => variant !== "no lock" || path !== "poetry.lock")
      .map(([path, value]): [string, string] => {
        if (variant === "nested group" && path === "localpkg/pyproject.toml")
          return [path, value + '[tool.poetry.group.dev.dependencies]\nchild={path="child"}\n'];
        if (variant === "conditional" && path === "pyproject.toml")
          return [path, value.replace("develop = true", 'develop = true, python = ">=3.13"')];
        if (variant === "missing dependency" && path === "poetry.lock")
          return [
            path,
            value.replace(/\[\[package\]\]\nname = "colorama"[\s\S]*?(?=\[\[package\]\])/u, ""),
          ];
        return [path, value];
      });
    await fixture({ files: inputs }, async (f) => {
      const { env, release } = await barrier(f, "poetry");
      await writeFile(release, "");
      await rejects(
        f,
        join(f.outputParent, "out"),
        variant === "missing dependency" ? "VERSION_DIVERGENT" : "LAYOUT_UNSUPPORTED",
        env,
      );
    });
  });
}

void test("[RR-010] Given uv.lock and Poetry settings, When checking frozen metadata, Then only uv owns validation", async () => {
  await fixture(
    {
      files: [
        [
          "pyproject.toml",
          '[project]\nname = "app"\nversion = "1.2.3"\nrequires-python = ">=3.11"\ndependencies = []\n[tool.poetry]\npackage-mode = false\n',
        ],
        [
          "uv.lock",
          'version = 1\nrevision = 3\nrequires-python = ">=3.12"\n\n[[package]]\nname = "app"\nversion = "1.2.3"\nsource = { virtual = "." }\n',
        ],
      ],
    },
    async (f) => {
      const { env, release } = await barrier(f, "poetry");
      await writeFile(release, "");
      await writeFile(join(f.outputParent, "uv"), "#!/bin/sh\nexit 42\n", { mode: 0o755 });
      const result = await start(f, join(f.outputParent, "out"), env).result;
      assert.equal(result.code, 1);
      assert.match(result.body, /uv lock --check --offline: exit 42/u);
    },
  );
});

void test("[RR-010/011/012] Given nested Cargo and Poetry workspace roots, When proposing, Then each path is prefixed once", async () => {
  const files = await poetryFiles("api/");
  files.push(
    [
      "rust/Cargo.toml",
      '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n[workspace.package]\nversion = "1.2.3"\n',
    ],
    [
      "rust/crates/lib/Cargo.toml",
      '[package]\nname = "widget"\nversion.workspace = true\nedition = "2021"\n',
    ],
    ["rust/crates/lib/src/lib.rs", "pub fn app() {}\n"],
    ["rust/Cargo.lock", 'version = 4\n\n[[package]]\nname = "widget"\nversion = "1.2.3"\n'],
  );
  await fixture(
    { config: JSON.stringify({ versionDirectories: { python: "api", cargo: "rust" } }), files },
    async (f) => {
      const { env, release } = await barrier(f, "poetry");
      await writeFile(release, "");
      await writeFile(join(f.outputParent, "cargo"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const out = join(f.outputParent, "out");
      const result = await start(f, out, env).result;
      assert.equal(result.code, 0, result.body);
      for (const path of [
        "rust/Cargo.toml",
        "rust/Cargo.lock",
        "api/pyproject.toml",
        "api/poetry.lock",
        "api/localpkg/pyproject.toml",
      ])
        assert.match(await readFile(join(out, path), "utf8"), /1\.3\.0/u);
    },
  );
});

void test("[RR-010] Given mixed unconditional and conditional uv sources, When a local pin would change, Then ambiguous ownership blocks", async () => {
  await fixture(
    {
      files: [
        [
          "pyproject.toml",
          `[tool.uv.workspace]
members = ["libs/*"]
[tool.uv.sources]
lib = [{ workspace = true }, { workspace = true, extra = "dev" }]
`,
        ],
        [
          "libs/app/pyproject.toml",
          '[project]\nname="app"\nversion="1.2.3"\ndependencies=["lib==1.2.3"]\n',
        ],
        ["libs/lib/pyproject.toml", '[project]\nname="lib"\nversion="1.2.3"\n'],
        [
          "uv.lock",
          `version = 1
[[package]]
name = "app"
version = "1.2.3"
source = { editable = "libs/app" }
[[package]]
name = "lib"
version = "1.2.3"
source = { editable = "libs/lib" }
`,
        ],
      ],
    },
    async (f) => {
      const { env, release, marker } = await barrier(f, "uv");
      await writeFile(release, "");
      await rejects(f, join(f.outputParent, "out"), "VERSION_AMBIGUOUS", env);
      assert.equal(existsSync(marker), false);
    },
  );
});
