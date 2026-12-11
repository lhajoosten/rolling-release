import { glob, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isScalar, parse as parseYaml, parseAllDocuments, stringify as stringifyYaml } from "yaml";
import { jsonPropertyRange, record, updatePackageVersion } from "./version-adapters.ts";

async function readRootFile(root: string, path: string): Promise<string> {
  const target = join(root, path);
  const info = await lstat(target);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe workspace input: ${path}`);
  return readFile(target, "utf8");
}

function object(source: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error(`${label} must be valid JSON.`);
  }
  if (!record(value)) throw new Error(`${label} must be a JSON object.`);
  return value;
}

type StringState = { inString: boolean; escaped: boolean };

function consumeBunString(state: StringState, char: string) {
  if (state.escaped) state.escaped = false;
  else if (char === "\\") state.escaped = true;
  else if (char === '"') state.inString = false;
}

function bunComment(source: string, index: number) {
  if (source[index] !== "/") return null;
  const opening = source.slice(index, index + 2);
  if (opening === "//") {
    const end = source.indexOf("\n", index + 2);
    return { end: end < 0 ? source.length : end, text: "\n" };
  }
  if (opening === "/*") {
    const end = source.indexOf("*/", index + 2);
    if (end < 0) throw new Error("Unterminated Bun lockfile comment.");
    return { end: end + 1, text: " " };
  }
  return null;
}

function trailingBunComma(source: string, index: number) {
  let look = index + 1;
  while (/\s/u.test(source[look] ?? " ") && look < source.length) look++;
  return source[look] === "]" || source[look] === "}";
}

// Bun's text lockfile is JSON with comments and optional trailing commas.
function bunJson(source: string): Record<string, unknown> {
  let result = "";
  const state: StringState = { inString: false, escaped: false };
  for (let index = 0; index < source.length; index++) {
    const char = source[index] ?? "";
    if (state.inString) {
      consumeBunString(state, char);
      result += char;
      continue;
    }
    const comment = bunComment(source, index);
    if (comment) {
      index = comment.end;
      result += comment.text;
      continue;
    }
    if (char === '"') state.inString = true;
    if (char !== "," || !trailingBunComma(source, index)) result += char;
  }
  return object(result, "bun.lock");
}

function replaceProperty(source: string, key: string, value: string, label: string): string {
  const range = jsonPropertyRange(source, key, label);
  if (!range) throw new Error(`${label} is missing ${key}.`);
  return source.slice(0, range.start) + value + source.slice(range.end);
}

function rangeVersion(value: string, previous: string, next: string): string {
  if (
    ["workspace:*", "workspace:^", "workspace:~", "*"].includes(value) ||
    value.startsWith("file:") ||
    value.startsWith("link:")
  )
    return value;
  const match = /^(workspace:)?([~^]?)(.+)$/u.exec(value);
  if (!match || match[3] !== previous)
    throw new Error(`Unsupported local dependency version: ${value}`);
  return `${match[1] ?? ""}${match[2] ?? ""}${next}`;
}

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
const pnpmDependencyFields = ["dependencies", "devDependencies", "optionalDependencies"] as const;

type JsonObject = Record<string, unknown>;
type Versions = { previous: string; next: string };
type Member = { path: string; source: string; data: JsonObject };
type Workspace = {
  paths: ReadonlySet<string>;
  members: ReadonlyMap<string, Member>;
  versions: Versions;
};

function isMissing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function optionalRootFile(root: string, path: string) {
  try {
    return await readRootFile(root, path);
  } catch (error) {
    if (!isMissing(error)) throw error;
    return null;
  }
}

async function optionalStat(root: string, path: string) {
  try {
    return await lstat(join(root, path));
  } catch (error) {
    if (!isMissing(error)) throw error;
    return null;
  }
}

function workspacePatterns(manifest: JsonObject, pnpm: string | null): unknown {
  const patterns = record(manifest.workspaces) ? manifest.workspaces.packages : manifest.workspaces;
  if (pnpm === null) return patterns;
  const yaml: unknown = parseYaml(pnpm);
  if (!record(yaml)) throw new Error("Invalid pnpm workspace configuration.");
  if (
    patterns !== undefined &&
    yaml.packages !== undefined &&
    JSON.stringify(patterns) !== JSON.stringify(yaml.packages)
  )
    throw new Error("Conflicting workspace definitions.");
  return patterns ?? yaml.packages;
}

function safePattern(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !value.startsWith("!") &&
    !value.startsWith("/") &&
    !value.split("/").includes("..")
  );
}

function initialVersion(manifest: JsonObject, previous: string | null) {
  if (previous !== null) return previous;
  if (manifest.version !== "0.0.0" && manifest.version !== "0.1.0")
    throw new Error("Workspace bootstrap requires a 0.0.0 or 0.1.0 manifest version.");
  return manifest.version;
}

async function assertNoSymlink(root: string, path: string) {
  let current = root;
  for (const segment of path.split("/")) {
    current = join(current, segment);
    if ((await lstat(current)).isSymbolicLink())
      throw new Error(`Workspace path is a symlink: ${path}`);
  }
}

async function addWorkspacePaths(root: string, pattern: string, paths: Set<string>) {
  if (pattern === ".") return;
  let matched = false;
  for await (const path of glob(`${pattern}/package.json`, { cwd: root })) {
    if (path.split("/").includes("node_modules")) continue;
    await assertNoSymlink(root, path);
    paths.add(path);
    matched = true;
    if (paths.size > 1000) throw new Error("Too many workspace packages.");
  }
  if (!matched) throw new Error(`Workspace pattern matches no package: ${pattern}`);
}

async function workspaceMembers(root: string, paths: ReadonlySet<string>, rootSource: string) {
  const members = new Map<string, Member>();
  for (const path of [...paths].toSorted()) {
    const source = path === "package.json" ? rootSource : await readFile(join(root, path), "utf8");
    const data = object(source, path);
    if (typeof data.name !== "string" || !data.name || members.has(data.name))
      throw new Error(`Missing or duplicate package name in ${path}.`);
    members.set(data.name, { path, source, data });
  }
  return members;
}

function localRanges(
  deps: JsonObject,
  workspace: Workspace,
  invalidDependency: (name: string) => string,
): [string, string][] {
  const updated: [string, string][] = [];
  for (const [name, value] of Object.entries(deps)) {
    if (!workspace.members.has(name)) continue;
    if (typeof value !== "string") throw new Error(invalidDependency(name));
    const { previous, next } = workspace.versions;
    updated.push([name, rangeVersion(value, previous, next)]);
  }
  return updated;
}

function updateManifestDependencies(
  source: string,
  member: Member,
  key: (typeof dependencyFields)[number],
  workspace: Workspace,
) {
  const { data, path } = member;
  const deps = data[key];
  if (deps === undefined) return source;
  if (!record(deps)) throw new Error(`Invalid ${key} in ${path}.`);
  const field = jsonPropertyRange(source, key, path);
  if (!field) throw new Error(`Missing ${key} in ${path}.`);
  let section = source.slice(field.start, field.end);
  for (const [name, value] of localRanges(
    deps,
    workspace,
    (dependency) => `Invalid local dependency ${dependency}.`,
  ))
    section = replaceProperty(section, name, JSON.stringify(value), path);
  return source.slice(0, field.start) + section + source.slice(field.end);
}

function updatedManifests(workspace: Workspace) {
  const { previous, next } = workspace.versions;
  const files = new Map<string, string>();
  for (const member of workspace.members.values()) {
    let updated = updatePackageVersion(member.source, {
      currentVersion: previous,
      nextVersion: next,
    }).content;
    for (const field of dependencyFields)
      updated = updateManifestDependencies(updated, member, field, workspace);
    if (updated !== member.source) files.set(member.path, updated);
  }
  return files;
}

async function discoverLockfiles(root: string) {
  let npmLock: string | null = null;
  let bunLock = false;
  for (const path of ["package-lock.json", "npm-shrinkwrap.json", "bun.lock", "bun.lockb"]) {
    const info = await optionalStat(root, path);
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Unsafe lockfile: ${path}`);
    if (path === "bun.lockb")
      throw new Error("Binary bun.lockb is unsupported; migrate to bun.lock first.");
    if (path === "bun.lock") {
      bunLock = true;
      continue;
    }
    if (npmLock !== null) throw new Error("Only one npm lockfile is supported.");
    npmLock = path;
  }
  return { npmLock, bunLock };
}

function workspaceKey(path: string) {
  return path === "package.json" ? "" : path.slice(0, -"/package.json".length);
}

function updateLockDependencies(entry: JsonObject, workspace: Workspace, label: string) {
  for (const field of dependencyFields) {
    const deps = entry[field];
    if (deps === undefined) continue;
    if (!record(deps)) throw new Error(`Invalid ${label} dependencies.`);
    for (const [name, version] of localRanges(
      deps,
      workspace,
      (dependency) => `Invalid ${label} local dependency ${dependency}.`,
    ))
      deps[name] = version;
  }
}

function revisedJson(lock: JsonObject, original: string) {
  return JSON.stringify(lock) === original ? null : `${JSON.stringify(lock, null, 2)}\n`;
}

function updateBunLock(source: string, workspace: Workspace) {
  const lock = bunJson(source);
  const original = JSON.stringify(lock);
  if (![1, 2].includes(Number(lock.lockfileVersion)) || !record(lock.workspaces))
    throw new Error("Unsupported Bun lockfile.");
  const { previous, next } = workspace.versions;
  for (const path of workspace.paths) {
    const key = workspaceKey(path);
    const entry = lock.workspaces[key];
    if (!record(entry)) throw new Error(`Missing Bun workspace entry ${key}.`);
    if (entry.version !== undefined) {
      if (entry.version !== previous) throw new Error(`Stale Bun workspace entry ${key}.`);
      entry.version = next;
    }
    updateLockDependencies(entry, workspace, "Bun");
  }
  return revisedJson(lock, original);
}

function legacyLinkMatches(link: unknown, version: unknown) {
  return (
    record(link) &&
    link.link === true &&
    typeof link.resolved === "string" &&
    version === "file:" + link.resolved
  );
}

function updateNpmMirrors(
  dependencies: JsonObject,
  packages: JsonObject,
  workspace: Workspace,
  path: string,
) {
  for (const [name, legacy] of Object.entries(dependencies)) {
    if (!workspace.members.has(name) || !record(legacy) || !record(legacy.requires)) continue;
    if (!legacyLinkMatches(packages["node_modules/" + name], legacy.version)) continue;
    for (const [dependency, version] of localRanges(
      legacy.requires,
      workspace,
      () => "Invalid workspace dependency mirror in " + path,
    ))
      legacy.requires[dependency] = version;
  }
}

function updateNpmLock(source: string, path: string, workspace: Workspace) {
  const lock = object(source, path);
  const original = JSON.stringify(lock);
  const { previous, next } = workspace.versions;
  if (
    ![2, 3].includes(Number(lock.lockfileVersion)) ||
    lock.version !== previous ||
    !record(lock.packages)
  )
    throw new Error(`Invalid or stale ${path}.`);
  lock.version = next;
  for (const member of workspace.paths) {
    const key = workspaceKey(member);
    const entry = lock.packages[key];
    if (!record(entry) || entry.version !== previous)
      throw new Error(`Missing or stale ${path} workspace entry ${key}.`);
    entry.version = next;
    updateLockDependencies(entry, workspace, path);
  }
  if (lock.lockfileVersion === 2 && record(lock.dependencies))
    updateNpmMirrors(lock.dependencies, lock.packages, workspace, path);
  return revisedJson(lock, original);
}

function pnpmImporters(value: unknown): JsonObject {
  if (!record(value) || !record(value.importers)) throw new Error("Invalid pnpm lockfile.");
  return value.importers;
}

function managerConfigOnly(importers: JsonObject) {
  const importer = importers["."];
  if (Object.keys(importers).length !== 1 || !record(importer)) return false;
  const keys = Object.keys(importer);
  return (
    keys.length > 0 &&
    keys.every((key) => key === "configDependencies" || key === "packageManagerDependencies")
  );
}

function assertDualPnpmLayout(config: JsonObject, project: JsonObject) {
  const containsConfig = Object.values(project).some(
    (importer) =>
      record(importer) &&
      ("configDependencies" in importer || "packageManagerDependencies" in importer),
  );
  if (!managerConfigOnly(config) || containsConfig)
    throw new Error("Unsupported pnpm lockfile document layout.");
}

function localPnpmSpecifier(entry: unknown, name: string, key: string) {
  if (
    !record(entry) ||
    typeof entry.specifier !== "string" ||
    typeof entry.version !== "string" ||
    !entry.version.startsWith("link:")
  )
    throw new Error(`Invalid pnpm local lock entry ${name} in ${key}.`);
  return { entry, specifier: entry.specifier };
}

type PnpmSpecifier = { location: string[]; entry: JsonObject; original: string; updated: string };
type PnpmDocument = ReturnType<typeof parseAllDocuments>[number];

function pnpmFieldSpecifiers(deps: unknown, key: string, field: string, workspace: Workspace) {
  const changes: PnpmSpecifier[] = [];
  if (deps === undefined) return changes;
  if (!record(deps)) throw new Error("Invalid pnpm dependencies.");
  for (const [name, lockEntry] of Object.entries(deps)) {
    if (!workspace.members.has(name)) continue;
    const { entry, specifier } = localPnpmSpecifier(lockEntry, name, key);
    const { previous, next } = workspace.versions;
    const updated = rangeVersion(specifier, previous, next);
    if (updated !== specifier)
      changes.push({
        location: ["importers", key, field, name, "specifier"],
        entry,
        original: specifier,
        updated,
      });
  }
  return changes;
}

function changedPnpmSpecifiers(key: string, value: unknown, workspace: Workspace) {
  if (!record(value)) throw new Error("Invalid pnpm importer.");
  return pnpmDependencyFields.flatMap((field) =>
    pnpmFieldSpecifiers(value[field], key, field, workspace),
  );
}

function pnpmSpecifierEdit(source: string, document: PnpmDocument, change: PnpmSpecifier) {
  const node = document.getIn(change.location, true);
  if (!isScalar(node) || !node.range) throw new Error("Unsupported pnpm specifier layout.");
  const [start, end] = node.range;
  const original = source.slice(start, end);
  const allowed = [change.original, `'${change.original}'`, JSON.stringify(change.original)];
  if (!allowed.includes(original)) throw new Error("Unsupported pnpm specifier layout.");
  const quote = original.startsWith("'") ? "'" : original.startsWith('"') ? '"' : "";
  return { start, end, text: quote + change.updated + quote };
}

function patchPnpmSource(
  source: string,
  document: PnpmDocument,
  changes: readonly PnpmSpecifier[],
) {
  const edits = changes.map((change) => pnpmSpecifierEdit(source, document, change));
  let updated = source;
  for (const edit of edits.toSorted((a, b) => b.start - a.start))
    updated = updated.slice(0, edit.start) + edit.text + updated.slice(edit.end);
  return updated;
}

function updatePnpmLock(source: string, workspace: Workspace) {
  const documents = parseAllDocuments(source);
  if (documents.length < 1 || documents.length > 2 || documents.some((doc) => doc.errors.length))
    throw new Error("Invalid pnpm lockfile documents.");
  const locks: unknown[] = documents.map((doc) => doc.toJS());
  const importers = locks.map(pnpmImporters);
  const config = importers[0];
  const project = importers[1];
  if (!config) throw new Error("Invalid pnpm lockfile.");
  if (project) assertDualPnpmLayout(config, project);
  const changes = Object.entries(project ?? config).flatMap(([key, importer]) =>
    changedPnpmSpecifiers(key, importer, workspace),
  );
  if (!changes.length) return null;
  const document = documents[1];
  if (document) return patchPnpmSource(source, document, changes);
  for (const change of changes) change.entry.specifier = change.updated;
  return stringifyYaml(locks[0]);
}

function saveLock(files: Map<string, string>, path: string, change: string | null) {
  if (change !== null) files.set(path, change);
}

async function updateLockfiles(
  root: string,
  pnpm: string | null,
  files: Map<string, string>,
  workspace: Workspace,
) {
  const { bunLock, npmLock } = await discoverLockfiles(root);
  if (bunLock)
    saveLock(
      files,
      "bun.lock",
      updateBunLock(await readFile(join(root, "bun.lock"), "utf8"), workspace),
    );
  if (npmLock !== null)
    saveLock(
      files,
      npmLock,
      updateNpmLock(await readFile(join(root, npmLock), "utf8"), npmLock, workspace),
    );
  if (pnpm === null) return;
  const pnpmLock = await optionalRootFile(root, "pnpm-lock.yaml");
  if (pnpmLock !== null) saveLock(files, "pnpm-lock.yaml", updatePnpmLock(pnpmLock, workspace));
}

/** Update a shared Node workspace. Return null when the root is not a workspace. */
export async function planNodeWorkspace(
  root: string,
  previous: string | null,
  next: string,
): Promise<ReadonlyMap<string, string> | null> {
  const source = await optionalRootFile(root, "package.json");
  if (source === null) return null;
  const manifest = object(source, "package.json");
  const pnpm = await optionalRootFile(root, "pnpm-workspace.yaml");
  let patterns = workspacePatterns(manifest, pnpm);
  if (patterns === undefined && (await optionalStat(root, "bun.lock"))) patterns = [];
  if (patterns === undefined) return null;
  if (!Array.isArray(patterns) || !patterns.every(safePattern))
    throw new Error("Unsupported workspace member patterns.");

  const versions = { previous: initialVersion(manifest, previous), next };
  const paths = new Set(["package.json"]);
  for (const pattern of patterns) await addWorkspacePaths(root, pattern, paths);
  const members = await workspaceMembers(root, paths, source);
  const workspace = { paths, members, versions };
  const files = updatedManifests(workspace);
  await updateLockfiles(root, pnpm, files, workspace);
  return files;
}
