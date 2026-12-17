import { glob, lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { readCargoContents, updateCargoVersions } from "./cargo-version.ts";
import { updateNpmLockVersion } from "./npm-version.ts";
import { planNodeWorkspace } from "./node-workspace.ts";
import { planPythonWorkspace } from "./python-workspace.ts";
import { planPoetryWorkspace } from "./poetry-workspace.ts";
import { updateUvLockVersion } from "./uv-version.ts";
import { record, updatePackageVersion, updatePyprojectVersion } from "./version-adapters.ts";
import type { VersionPlan } from "./version-adapters.ts";
import {
  isCargoManifest,
  maxCargoMembers,
  parseVersionDirectories,
  type VersionDirectories,
  type CargoPath,
} from "./version-paths.ts";

const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

function versionFileReader(directory: string) {
  return async function get(path: string): Promise<string | null> {
    let current = directory;
    for (const segment of path.split("/")) {
      if (!segment || segment === "." || segment === "..")
        throw new Error("Unsafe version file path.");
      current = join(current, segment);
      let info;
      try {
        info = await lstat(current);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
        throw error;
      }
      if (info.isSymbolicLink()) throw new Error(`Version input is a symlink: ${path}`);
    }
    return readFile(current, "utf8");
  };
}

async function collectCargoPattern(directory: string, pattern: string, cargoMembers: CargoPath[]) {
  let found = false;
  for await (const path of glob(`${pattern}/Cargo.toml`, { cwd: directory })) {
    if (!isCargoManifest(path)) throw new Error(`Unsafe Cargo workspace path: ${path}`);
    if (!cargoMembers.includes(path)) cargoMembers.push(path);
    found = true;
  }
  if (!found) throw new Error(`Cargo workspace member matches no manifest: ${pattern}`);
}

async function collectCargoMembers(
  directory: string,
  patterns: unknown[],
  cargoMembers: CargoPath[],
) {
  for (const pattern of patterns) {
    if (typeof pattern !== "string" || pattern.startsWith("/") || pattern.split("/").includes(".."))
      throw new Error("Unsafe Cargo workspace pattern.");
    await collectCargoPattern(directory, pattern, cargoMembers);
    if (cargoMembers.length > maxCargoMembers) throw new Error("Too many Cargo workspace members.");
  }
}

async function findCargoMembers(
  directory: string,
  cargoRoot: string | null,
): Promise<CargoPath[] | undefined> {
  let cargoMembers: CargoPath[] | undefined;
  if (cargoRoot !== null) {
    const data: unknown = getStaticTOMLValue(parseTOML(cargoRoot));
    if (record(data) && record(data.workspace) && Array.isArray(data.workspace.members)) {
      cargoMembers = [];
      const excludes = data.workspace.exclude;
      if (excludes !== undefined && (!Array.isArray(excludes) || excludes.length))
        throw new Error("Cargo workspace exclusions are unsupported.");
      await collectCargoMembers(directory, data.workspace.members, cargoMembers);
      cargoMembers.sort();
    }
  }
  return cargoMembers;
}

async function applyNodeUpdates(
  node: string,
  npm: string | null,
  shrinkwrap: string | null,
  plan: VersionPlan,
  get: ReturnType<typeof versionFileReader>,
) {
  for (const path of ["bun.lock", "bun.lockb"]) {
    if ((await get(path)) !== null) throw new Error(`${path} updates are not yet supported.`);
  }

  const result = new Map<string, string>();
  const update = updatePackageVersion(node, plan);
  if (update.content !== node) result.set("package.json", update.content);
  const lock = npm ?? shrinkwrap;
  const path = npm ? "package-lock.json" : "npm-shrinkwrap.json";
  if (lock) {
    const updated = updateNpmLockVersion(lock, path, update.version, plan);
    if (updated !== lock) result.set(path, updated);
  }
  return result;
}

type ProjectRoot = Awaited<ReturnType<typeof projectRoot>>;
type VersionChanges = Map<string, string | Uint8Array>;

async function planNodeUpdates(
  project: ProjectRoot,
  plan: VersionPlan,
  nextVersion: string,
  result: VersionChanges,
) {
  const { directory, source: node, get, pathFor } = project;
  const [npm, shrinkwrap] = await Promise.all([
    get("package-lock.json"),
    get("npm-shrinkwrap.json"),
  ]);
  if (npm && shrinkwrap) throw new Error("Only one npm lockfile is supported.");
  if ((npm || shrinkwrap) && !node) throw new Error("npm lockfile requires package.json.");
  if (!node) return;
  const workspace = await planNodeWorkspace(directory, plan.currentVersion, nextVersion);
  const files = workspace ?? (await applyNodeUpdates(node, npm, shrinkwrap, plan, get));
  for (const [path, content] of files) result.set(pathFor(path), content);
}

function applyPythonUpdates(python: string, uv: string | null, plan: VersionPlan) {
  const result = new Map<string, string>();
  const update = updatePyprojectVersion(python, plan);
  if (update.content !== python) result.set("pyproject.toml", update.content);
  if (uv) {
    const updated = updateUvLockVersion(python, uv, update, plan);
    if (updated !== uv) result.set("uv.lock", updated);
  }
  return result;
}

async function planPythonUpdates(
  project: ProjectRoot,
  plan: VersionPlan,
  nextVersion: string,
  result: VersionChanges,
) {
  const { directory, source: python, get, pathFor } = project;
  const uv = await get("uv.lock");
  if (uv && !python) throw new Error("uv.lock requires pyproject.toml.");
  if (!python) return;
  const pythonWorkspace = await planPythonWorkspace(directory, plan.currentVersion, nextVersion);
  const poetryWorkspace = await planPoetryWorkspace(directory, plan.currentVersion, nextVersion);
  if (pythonWorkspace && poetryWorkspace)
    throw new Error("Combining uv and Poetry workspaces is unsupported.");
  const files = pythonWorkspace ?? poetryWorkspace ?? applyPythonUpdates(python, uv, plan);
  for (const [path, content] of files) result.set(pathFor(path), content);
}

// Keep adapter paths relative to their workspace. Check every prefix from the
// checkout root before handing a directory to an adapter that reads it directly.
async function projectRoot(root: string, prefix: string | undefined, manifest: string) {
  const read = versionFileReader(root);
  const pathFor = (path: string) => (prefix ? prefix + "/" + path : path);
  const get = (path: string) => read(pathFor(path));
  const source = await get(manifest);
  if (prefix && !source?.trim())
    throw new Error("Missing or empty configured manifest: " + pathFor(manifest));
  return { directory: join(root, prefix ?? ""), get, source, pathFor };
}

/** Plan edits without changing the worktree. Reject missing or unsafe input rather than guessing. */
export async function planVersionFiles(
  root: string,
  previousVersion: string | null,
  nextVersion: string,
  directories: VersionDirectories = {},
): Promise<ReadonlyMap<string, string | Uint8Array>> {
  if (
    (previousVersion !== null && !stableVersion.test(previousVersion)) ||
    !stableVersion.test(nextVersion)
  )
    throw new Error("Expected stable versions.");
  const paths = parseVersionDirectories(directories);
  const checkout = resolve(root);
  const plan = { currentVersion: previousVersion, nextVersion };
  const [node, python, cargo] = await Promise.all([
    projectRoot(checkout, paths.node, "package.json"),
    projectRoot(checkout, paths.python, "pyproject.toml"),
    projectRoot(checkout, paths.cargo, "Cargo.toml"),
  ]);
  const result: VersionChanges = new Map();
  await planNodeUpdates(node, plan, nextVersion, result);
  await planPythonUpdates(python, plan, nextVersion, result);

  const cargoMembers = await findCargoMembers(cargo.directory, cargo.source);
  const cargoContents = await readCargoContents(cargo.get, cargoMembers);
  const updates = updateCargoVersions(cargoContents, plan, cargoMembers);
  for (const file of updates?.files ?? [])
    if (file.before !== file.after) result.set(cargo.pathFor(file.path), file.after);
  return result;
}
