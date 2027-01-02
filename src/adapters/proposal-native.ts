import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ProposalEcosystemValidation } from "../domain/proposal/model.ts";
import type { VersionScope } from "../domain/proposal/scope.ts";

import { seedCargoRegistry } from "./cargo-registry.ts";

export interface NativeValidationInput {
  readonly root: string;
  readonly files: readonly string[];
  readonly scope: VersionScope;
  readonly pythonFlavor: "uv" | "poetry";
  readonly environment?: NodeJS.ProcessEnv;
  readonly signal?: AbortSignal | undefined;
}

export type NativeValidator = (
  input: NativeValidationInput,
) => Promise<readonly ProposalEcosystemValidation[]>;

interface CommandSpec {
  readonly ecosystem: "node" | "python" | "cargo";
  readonly executable: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

interface CommandResult {
  readonly ok: boolean;
  readonly detail: string;
}

function childEnvironment(environment: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  // Package managers consult dotfiles even when token variables are absent.
  // Keep the installed Rust toolchain, never the caller's Cargo credentials.
  const child: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    CARGO_HOME: join(home, "cargo"),
    UV_OFFLINE: "1",
    RUSTUP_AUTO_INSTALL: "0",
    POETRY_VIRTUALENVS_CREATE: "false",
  };
  if (environment.RUSTUP_HOME) child.RUSTUP_HOME = environment.RUSTUP_HOME;
  else if (environment.HOME) child.RUSTUP_HOME = join(environment.HOME, ".rustup");
  for (const key of [
    "PATH",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "RUSTUP_TOOLCHAIN",
  ]) {
    if (environment[key] !== undefined) child[key] = environment[key];
  }
  return child;
}

function execute(
  spec: CommandSpec,
  environment: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      spec.executable,
      spec.args,
      {
        cwd: spec.cwd,
        signal,
        encoding: "buffer",
        timeout: 30_000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...environment },
      },
      (error, _stdout, _stderr) => {
        if (error === null) {
          resolve({ ok: true, detail: "completed" });
          return;
        }
        resolve({ ok: false, detail: `exit ${String(error.code ?? "unknown")}` });
      },
    );
  });
}

function commandSpec(
  ecosystem: CommandSpec["ecosystem"],
  command: string,
  args: readonly string[],
  cwd: string,
): CommandSpec {
  return { ecosystem, executable: command, command: [command, ...args].join(" "), args, cwd };
}

function repoPath(root: string, path: string): string {
  return root === "" ? path : `${root}/${path}`;
}

function hasFile(input: NativeValidationInput, root: string, path: string): boolean {
  return input.files.includes(repoPath(root, path));
}

function cwdFor(input: NativeValidationInput, root: string): string {
  return root === "" ? input.root : join(input.root, ...root.split("/"));
}

function nodeSpecs(input: NativeValidationInput): CommandSpec[] {
  const root = input.scope.node;
  if (root === null) return [];
  const cwd = cwdFor(input, root);
  const specs: CommandSpec[] = [];
  const pnpmLock = hasFile(input, root, "pnpm-lock.yaml");
  const pnpmWorkspace = hasFile(input, root, "pnpm-workspace.yaml");
  if (pnpmLock || pnpmWorkspace) {
    const args = pnpmLock
      ? ["install", "--frozen-lockfile", "--offline", "--ignore-scripts", "--ignore-pnpmfile"]
      : ["install", "--lockfile-only", "--offline", "--ignore-scripts", "--ignore-pnpmfile"];
    specs.push(commandSpec("node", "pnpm", args, cwd));
  }
  if (hasFile(input, root, "bun.lock"))
    specs.push(
      commandSpec(
        "node",
        "bun",
        ["install", "--frozen-lockfile", "--offline", "--ignore-scripts"],
        cwd,
      ),
    );
  if (hasFile(input, root, "package-lock.json") || hasFile(input, root, "npm-shrinkwrap.json"))
    specs.push(
      commandSpec(
        "node",
        "npm",
        ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--offline"],
        cwd,
      ),
    );
  if (specs.length === 0)
    specs.push(
      commandSpec(
        "node",
        "npm",
        [
          "install",
          "--package-lock-only",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--offline",
        ],
        cwd,
      ),
    );
  return specs;
}

function pythonSpecs(input: NativeValidationInput): CommandSpec[] {
  const root = input.scope.python;
  if (root === null) return [];
  const cwd = cwdFor(input, root);
  if (input.pythonFlavor === "poetry") {
    const lock = hasFile(input, root, "poetry.lock");
    return [
      commandSpec(
        "python",
        "poetry",
        lock
          ? ["check", "--lock", "--no-interaction", "--no-cache", "--no-plugins"]
          : ["check", "--no-interaction", "--no-cache", "--no-plugins"],
        cwd,
      ),
    ];
  }
  const lock = hasFile(input, root, "uv.lock");
  return [
    commandSpec(
      "python",
      "uv",
      lock ? ["lock", "--check", "--offline"] : ["lock", "--dry-run", "--offline"],
      cwd,
    ),
  ];
}

function cargoSpecs(input: NativeValidationInput): CommandSpec[] {
  const root = input.scope.cargo;
  if (root === null) return [];
  const cwd = cwdFor(input, root);
  const specs: CommandSpec[] = [];
  if (!hasFile(input, root, "Cargo.lock"))
    specs.push(commandSpec("cargo", "cargo", ["generate-lockfile", "--offline"], cwd));
  specs.push(
    commandSpec(
      "cargo",
      "cargo",
      ["metadata", "--locked", "--offline", "--format-version", "1"],
      cwd,
    ),
  );
  return specs;
}

export async function validateNativeEcosystems(
  input: NativeValidationInput,
): Promise<readonly ProposalEcosystemValidation[]> {
  const specs = [...nodeSpecs(input), ...pythonSpecs(input), ...cargoSpecs(input)];
  const home = await mkdtemp(join(tmpdir(), "rolling-release-validator-"));
  try {
    const parent = input.environment ?? process.env;
    const environment = childEnvironment(parent, home);
    if (input.scope.cargo !== null) await seedCargoRegistry(parent, home, input.files);
    const validations: ProposalEcosystemValidation[] = [];
    for (const item of specs) {
      input.signal?.throwIfAborted();
      const result = await execute(item, environment, input.signal);
      validations.push({
        ecosystem: item.ecosystem,
        command: item.command,
        ok: result.ok,
        detail: result.detail,
      });
    }
    return validations;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}
