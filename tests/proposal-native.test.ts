import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  validateNativeEcosystems,
  type NativeValidationInput,
} from "../src/adapters/proposal-native.ts";
import { proposalFixture, runProposal } from "./helpers/proposal-fixture.ts";

function available(command: string): boolean {
  try {
    execFileSync("which", [command], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function run(command: string, args: readonly string[], cwd: string): void {
  execFileSync(command, args, { cwd, env: process.env, stdio: "pipe" });
}

async function project(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-native-"));
  return {
    root,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function write(root: string, path: string, content: string): Promise<void> {
  const target = join(root, ...path.split("/"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

function input(
  root: string,
  files: readonly string[],
  scope: NativeValidationInput["scope"],
  pythonFlavor: NativeValidationInput["pythonFlavor"] = "uv",
): NativeValidationInput {
  return { root, files, scope, pythonFlavor, environment: process.env };
}

function assertValid(
  validations: readonly { readonly ok: boolean; readonly command: string }[],
  command: RegExp,
): void {
  assert.ok(validations.length > 0);
  assert.ok(
    validations.every((validation) => validation.ok),
    JSON.stringify(validations),
  );
  assert.match(validations[0]?.command ?? "", command);
}

void test(
  "[RR-009] Given a real npm lockfile, When validated, Then npm ci succeeds offline",
  { skip: !available("npm") ? "npm is not on PATH" : false },
  async () => {
    const fixture = await project();
    try {
      await write(
        fixture.root,
        "package.json",
        '{"name":"native-npm","version":"1.2.0","private":true}\n',
      );
      run(
        "npm",
        [
          "install",
          "--package-lock-only",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--offline",
        ],
        fixture.root,
      );
      const validations = await validateNativeEcosystems(
        input(fixture.root, ["package.json", "package-lock.json"], {
          node: "",
          python: null,
          cargo: null,
        }),
      );
      assertValid(validations, /^npm ci /u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-009] Given a real pnpm workspace lockfile, When validated, Then frozen offline installation succeeds",
  { skip: !available("pnpm") ? "pnpm is not on PATH" : false },
  async () => {
    const fixture = await project();
    try {
      await write(
        fixture.root,
        "package.json",
        '{"name":"native-pnpm","version":"1.2.0","private":true,"workspaces":["packages/*"]}\n',
      );
      await write(fixture.root, "packages/foo/package.json", '{"name":"foo","version":"1.2.0"}\n');
      await write(fixture.root, "pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n");
      run(
        "pnpm",
        ["install", "--lockfile-only", "--offline", "--ignore-scripts", "--ignore-pnpmfile"],
        fixture.root,
      );
      const validations = await validateNativeEcosystems(
        input(
          fixture.root,
          ["package.json", "packages/foo/package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"],
          { node: "", python: null, cargo: null },
        ),
      );
      assertValid(validations, /^pnpm install .*--frozen-lockfile/u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-009] Given a real Bun text lockfile, When validated, Then frozen offline installation succeeds",
  { skip: !available("bun") ? "bun is not on PATH" : false },
  async () => {
    const fixture = await project();
    try {
      await write(
        fixture.root,
        "package.json",
        '{"name":"native-bun","version":"1.2.0","private":true,"workspaces":["packages/*"]}\n',
      );
      await write(fixture.root, "packages/foo/package.json", '{"name":"foo","version":"1.2.0"}\n');
      run(
        "bun",
        ["install", "--lockfile-only", "--save-text-lockfile", "--offline", "--ignore-scripts"],
        fixture.root,
      );
      const validations = await validateNativeEcosystems(
        input(fixture.root, ["package.json", "packages/foo/package.json", "bun.lock"], {
          node: "",
          python: null,
          cargo: null,
        }),
      );
      assertValid(validations, /^bun install .*--frozen-lockfile/u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-010] Given a real uv lockfile, When validated, Then the frozen lock check succeeds offline",
  { skip: !available("uv") ? "uv is not on PATH" : false },
  async () => {
    const fixture = await project();
    try {
      await write(
        fixture.root,
        "pyproject.toml",
        '[project]\nname = "native-uv"\nversion = "1.2.0"\nrequires-python = ">=3.12"\ndependencies = []\n',
      );
      run("uv", ["lock", "--offline"], fixture.root);
      const validations = await validateNativeEcosystems(
        input(fixture.root, ["pyproject.toml", "uv.lock"], {
          node: null,
          python: "",
          cargo: null,
        }),
      );
      assertValid(validations, /^uv lock --check --offline/u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-010] Given a real Poetry lockfile, When validated, Then the lock metadata check succeeds",
  { skip: !available("poetry") ? "poetry is not on PATH" : false },
  async () => {
    const fixture = await project();
    try {
      await write(
        fixture.root,
        "pyproject.toml",
        '[tool.poetry]\nname = "native-poetry"\nversion = "1.2.0"\ndescription = "fixture"\nauthors = ["Test <test@example.invalid>"]\n\n[tool.poetry.dependencies]\npython = ">=3.12"\n',
      );
      run("poetry", ["lock", "--no-interaction", "--no-cache"], fixture.root);
      const validations = await validateNativeEcosystems(
        input(
          fixture.root,
          ["pyproject.toml", "poetry.lock"],
          { node: null, python: "", cargo: null },
          "poetry",
        ),
      );
      assertValid(validations, /^poetry check --lock /u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-011] Given a real Cargo lockfile, When validated, Then locked offline metadata succeeds",
  { skip: !available("cargo") ? "cargo is not on PATH" : false },
  async () => {
    const fixture = await project();
    try {
      await write(
        fixture.root,
        "Cargo.toml",
        '[package]\nname = "native-cargo"\nversion = "1.2.0"\nedition = "2021"\n',
      );
      await write(fixture.root, "src/lib.rs", "");
      run("cargo", ["generate-lockfile", "--offline"], fixture.root);
      const validations = await validateNativeEcosystems(
        input(fixture.root, ["Cargo.toml", "Cargo.lock", "src/lib.rs"], {
          node: null,
          python: null,
          cargo: "",
        }),
      );
      assertValid(validations, /^cargo metadata --locked --offline/u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test("[RR-013] Given ambient credentials, When a native command runs, Then credentials are not forwarded", async () => {
  const fixture = await project();
  try {
    const executable = join(fixture.root, "bin", "npm");
    const log = join(fixture.root, "observed-environment.json");
    await mkdir(dirname(executable), { recursive: true });
    await writeFile(
      executable,
      `#!/usr/bin/env node\nconst { writeFileSync } = require("node:fs");\nwriteFileSync(${JSON.stringify(log)}, JSON.stringify({ token: process.env.TSS_TOKEN ?? null }));\n`,
      "utf8",
    );
    await chmod(executable, 0o755);

    const validations = await validateNativeEcosystems({
      root: fixture.root,
      files: ["package.json", "package-lock.json"],
      scope: { node: "", python: null, cargo: null },
      pythonFlavor: "uv",
      environment: {
        PATH: `${dirname(executable)}:${process.env.PATH ?? ""}`,
        TSS_TOKEN: "fixture-secret",
      },
    });

    assert.equal(validations.length, 1);
    assert.equal(validations[0]?.ok, true);
    assert.deepEqual(JSON.parse(await readFile(log, "utf8")), { token: null });
    assert.doesNotMatch(await readFile(log, "utf8"), /fixture-secret/u);
  } finally {
    await fixture.cleanup();
  }
});

void test(
  "[RR-013] Given native validation failure, When commands are inspected, Then the failure is explicit without raw output",
  { skip: !available("npm") ? "npm is not on PATH" : false },
  async () => {
    const fixture = await project();
    try {
      await write(
        fixture.root,
        "package.json",
        '{"name":"native-npm","version":"9.9.9","private":true}\n',
      );
      await write(fixture.root, "package-lock.json", "not a valid lockfile\n");
      const validations = await validateNativeEcosystems(
        input(fixture.root, ["package.json", "package-lock.json"], {
          node: "",
          python: null,
          cargo: null,
        }),
      );
      assert.ok(validations.some((validation) => !validation.ok));
      for (const validation of validations)
        assert.doesNotMatch(validation.detail, /npm|registry|token|password/iu);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-009] Given a pnpm workspace, When proposed through the CLI, Then frozen validation and exact files are recorded",
  { skip: !available("pnpm") ? "pnpm is not on PATH" : false },
  async () => {
    const fixture = await proposalFixture({
      versions: false,
      files: [
        [
          "package.json",
          '{"name":"widget","version":"1.2.3","private":true,"workspaces":["packages/*"],"dependencies":{"foo":"workspace:^1.2.3"}}\n',
        ],
        ["packages/foo/package.json", '{"name":"foo","version":"1.2.3"}\n'],
        ["pnpm-workspace.yaml", "packages:\n  - 'packages/*'\n"],
      ],
      setup: async (root) => {
        run(
          "pnpm",
          ["install", "--lockfile-only", "--offline", "--ignore-scripts", "--ignore-pnpmfile"],
          root,
        );
      },
    });
    try {
      const result = await runProposal(fixture, "pnpm");
      assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
      const value = JSON.parse(result.stdout);
      assert.equal(value.status, "proposed");
      assert.deepEqual(value.manifest.scope, { node: "", python: null, cargo: null });
      assert.deepEqual(
        value.manifest.files.map((file: { path: string }) => file.path),
        [
          ".rolling-release/review.json",
          "CHANGELOG.md",
          "package.json",
          "packages/foo/package.json",
          "pnpm-lock.yaml",
        ],
      );
      assert.equal(value.manifest.validation.length, 1);
      assert.equal(value.manifest.validation[0].ok, true);
      assert.match(value.manifest.validation[0].command, /^pnpm install .*--frozen-lockfile/u);
      assert.match(await readFile(join(result.outputPath, "pnpm-lock.yaml"), "utf8"), /1\.3\.0/u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-009] Given a Bun workspace, When proposed through the CLI, Then frozen validation and exact files are recorded",
  { skip: !available("bun") ? "bun is not on PATH" : false },
  async () => {
    const fixture = await proposalFixture({
      versions: false,
      files: [
        [
          "package.json",
          '{"name":"widget","version":"1.2.3","private":true,"workspaces":["packages/*"]}\n',
        ],
        ["packages/foo/package.json", '{"name":"foo","version":"1.2.3"}\n'],
      ],
      setup: async (root) => {
        run(
          "bun",
          ["install", "--lockfile-only", "--save-text-lockfile", "--offline", "--ignore-scripts"],
          root,
        );
      },
    });
    try {
      const result = await runProposal(fixture, "bun");
      assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
      const value = JSON.parse(result.stdout);
      assert.equal(value.status, "proposed");
      assert.deepEqual(value.manifest.scope, { node: "", python: null, cargo: null });
      assert.deepEqual(
        value.manifest.files.map((file: { path: string }) => file.path),
        [
          ".rolling-release/review.json",
          "CHANGELOG.md",
          "bun.lock",
          "package.json",
          "packages/foo/package.json",
        ],
      );
      assert.equal(value.manifest.validation.length, 1);
      assert.equal(value.manifest.validation[0].ok, true);
      assert.match(value.manifest.validation[0].command, /^bun install .*--frozen-lockfile/u);
      assert.match(await readFile(join(result.outputPath, "bun.lock"), "utf8"), /1\.3\.0/u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-009] Given combined npm and Bun locks, When proposed through the CLI, Then every lockfile is validated",
  { skip: !available("npm") || !available("bun") ? "npm and bun are required" : false },
  async () => {
    const fixture = await proposalFixture({
      versions: false,
      files: [
        [
          "package.json",
          '{"name":"widget","version":"1.2.3","private":true,"workspaces":["packages/*"]}\n',
        ],
        ["packages/foo/package.json", '{"name":"foo","version":"1.2.3"}\n'],
      ],
      setup: async (root) => {
        run(
          "bun",
          ["install", "--lockfile-only", "--save-text-lockfile", "--offline", "--ignore-scripts"],
          root,
        );
        run(
          "npm",
          [
            "install",
            "--package-lock-only",
            "--offline",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
          ],
          root,
        );
      },
    });
    try {
      const result = await runProposal(fixture, "combined-node");
      assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
      const value = JSON.parse(result.stdout);
      assert.equal(value.status, "proposed");
      assert.deepEqual(value.manifest.scope, { node: "", python: null, cargo: null });
      assert.deepEqual(
        value.manifest.files.map((file: { path: string }) => file.path),
        [
          ".rolling-release/review.json",
          "CHANGELOG.md",
          "bun.lock",
          "package-lock.json",
          "package.json",
          "packages/foo/package.json",
        ],
      );
      assert.equal(value.manifest.validation.length, 2);
      assert.ok(value.manifest.validation.every((validation: { ok: boolean }) => validation.ok));
      assert.ok(
        value.manifest.validation.some((validation: { command: string }) =>
          /^bun install .*--frozen-lockfile/u.test(validation.command),
        ),
      );
      assert.ok(
        value.manifest.validation.some((validation: { command: string }) =>
          validation.command.startsWith("npm ci "),
        ),
      );
      assert.match(await readFile(join(result.outputPath, "bun.lock"), "utf8"), /1\.3\.0/u);
      assert.match(
        await readFile(join(result.outputPath, "package-lock.json"), "utf8"),
        /1\.3\.0/u,
      );
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-010] Given a nested uv project, When proposed through the CLI, Then the frozen lock check and exact files are recorded",
  { skip: !available("uv") ? "uv is not on PATH" : false },
  async () => {
    const fixture = await proposalFixture({
      versions: false,
      config: '{"versionDirectories":{"python":"backend"}}\n',
      files: [
        [
          "backend/pyproject.toml",
          '[project]\nname = "native-uv"\nversion = "1.2.3"\nrequires-python = ">=3.12"\ndependencies = []\n',
        ],
      ],
      setup: async (root) => {
        run("uv", ["lock", "--offline"], join(root, "backend"));
      },
    });
    try {
      const result = await runProposal(fixture, "uv");
      assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
      const value = JSON.parse(result.stdout);
      assert.equal(value.status, "proposed");
      assert.deepEqual(value.manifest.scope, { node: null, python: "backend", cargo: null });
      assert.deepEqual(
        value.manifest.files.map((file: { path: string }) => file.path),
        [
          ".rolling-release/review.json",
          "CHANGELOG.md",
          "backend/pyproject.toml",
          "backend/uv.lock",
        ],
      );
      assert.equal(value.manifest.validation.length, 1);
      assert.equal(value.manifest.validation[0].ok, true);
      assert.match(value.manifest.validation[0].command, /^uv lock --check --offline/u);
      assert.match(await readFile(join(result.outputPath, "backend/uv.lock"), "utf8"), /1\.3\.0/u);
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-010] Given a Poetry project, When proposed through the CLI, Then lock metadata validation and exact files are recorded",
  { skip: !available("poetry") ? "poetry is not on PATH" : false },
  async () => {
    const fixture = await proposalFixture({
      versions: false,
      files: [
        [
          "pyproject.toml",
          '[tool.poetry]\nname = "native-poetry"\nversion = "1.2.3"\ndescription = "fixture"\nauthors = ["Test <test@example.invalid>"]\n\n[tool.poetry.dependencies]\npython = ">=3.12"\n',
        ],
      ],
      setup: async (root) => {
        run("poetry", ["lock", "--no-interaction", "--no-cache"], root);
      },
    });
    try {
      const result = await runProposal(fixture, "poetry");
      assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
      const value = JSON.parse(result.stdout);
      assert.equal(value.status, "proposed");
      assert.deepEqual(value.manifest.scope, { node: null, python: "", cargo: null });
      assert.deepEqual(
        value.manifest.files.map((file: { path: string }) => file.path),
        [".rolling-release/review.json", "CHANGELOG.md", "pyproject.toml"],
      );
      assert.equal(value.manifest.validation.length, 1);
      assert.equal(value.manifest.validation[0].ok, true);
      assert.match(value.manifest.validation[0].command, /^poetry check --lock /u);
      await assert.rejects(readFile(join(result.outputPath, "poetry.lock")));
      assert.match(
        await readFile(join(fixture.root, "poetry.lock"), "utf8"),
        /lock-version = "2.1"/u,
      );
    } finally {
      await fixture.cleanup();
    }
  },
);

void test(
  "[RR-011] Given a Cargo crate, When proposed through the CLI, Then locked metadata validation and exact files are recorded",
  { skip: !available("cargo") ? "cargo is not on PATH" : false },
  async () => {
    const fixture = await proposalFixture({
      versions: false,
      files: [
        ["Cargo.toml", '[package]\nname = "native-cargo"\nversion = "1.2.3"\nedition = "2021"\n'],
        ["src/lib.rs", ""],
      ],
      setup: async (root) => {
        run("cargo", ["generate-lockfile", "--offline"], root);
      },
    });
    try {
      const result = await runProposal(fixture, "cargo");
      assert.equal(result.exitCode, 0, `${result.errors}\n${result.stdout}`);
      const value = JSON.parse(result.stdout);
      assert.equal(value.status, "proposed");
      assert.deepEqual(value.manifest.scope, { node: null, python: null, cargo: "" });
      assert.deepEqual(
        value.manifest.files.map((file: { path: string }) => file.path),
        [".rolling-release/review.json", "CHANGELOG.md", "Cargo.lock", "Cargo.toml"],
      );
      assert.equal(value.manifest.validation.length, 1);
      assert.equal(value.manifest.validation[0].ok, true);
      assert.match(value.manifest.validation[0].command, /^cargo metadata --locked --offline/u);
      assert.match(await readFile(join(result.outputPath, "Cargo.lock"), "utf8"), /1\.3\.0/u);
    } finally {
      await fixture.cleanup();
    }
  },
);
