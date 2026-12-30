import { execFile } from "node:child_process";
import { join } from "node:path";

import type { ProposalEcosystemValidation } from "../domain/proposal/model.ts";
import type { VersionScope } from "../domain/proposal/scope.ts";

export interface NativeValidationInput {
  readonly root: string;
  readonly files: readonly string[];
  readonly scope: VersionScope;
  readonly pythonFlavor: "uv" | "poetry";
  readonly environment?: NodeJS.ProcessEnv;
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

const nativeEnvironmentKeys = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "RUSTUP_TOOLCHAIN",
  "UV_CACHE_DIR",
  "POETRY_CACHE_DIR",
  "NPM_CONFIG_CACHE",
  "npm_config_cache",
  "PNPM_HOME",
  "BUN_INSTALL",
] as const;

function childEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // Native tools need path and cache settings, never ambient forge or AI credentials.
  const child: NodeJS.ProcessEnv = {};
  for (const key of nativeEnvironmentKeys) {
    const value = environment[key];
    if (value !== undefined) child[key] = value;
  }
  return child;
}

function execute(spec: CommandSpec, environment: NodeJS.ProcessEnv): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(
      spec.executable,
      spec.args,
      {
        cwd: spec.cwd,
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
  const environment = childEnvironment(input.environment ?? process.env);
  const validations: ProposalEcosystemValidation[] = [];
  for (const item of specs) {
    const result = await execute(item, environment);
    validations.push({
      ecosystem: item.ecosystem,
      command: item.command,
      ok: result.ok,
      detail: result.detail,
    });
  }
  return validations;
}
