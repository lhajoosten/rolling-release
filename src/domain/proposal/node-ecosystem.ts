import { ecosystemReader } from "./scope.ts";
import { isScalar, parse as parseYaml, parseAllDocuments } from "yaml";

import { parseUniqueJson } from "../config/unique-json.ts";
import { updateNpmLockVersion } from "../versions/npm-version.ts";
import { updatePackageVersion, record } from "../versions/version-adapters.ts";
import { VersionScopeError } from "./errors.ts";
import { replaceJsonValue } from "./json-source.ts";
import { assertSafeWorkspacePatterns, expandWorkspaceManifests } from "./workspace-patterns.ts";
import type { EcosystemInput, EcosystemPlan, VersionFileChange } from "./scope.ts";

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
const pnpmDependencyFields = ["dependencies", "devDependencies", "optionalDependencies"] as const;
const maxWorkspaceMembers = 1000;

type JsonObject = Record<string, unknown>;

function unsupported(detail: string, path?: string): VersionScopeError {
  return new VersionScopeError("layout-unsupported", detail, path);
}

function divergent(detail: string, path: string): VersionScopeError {
  return new VersionScopeError("version-divergent", detail, path);
}

function parseJsonObject(source: string, path: string, label: string): JsonObject {
  let value: unknown;
  try {
    value = parseUniqueJson(source);
  } catch {
    throw unsupported(`${label} must be valid JSON.`, path);
  }
  if (!record(value)) throw unsupported(`${label} must be a JSON object.`, path);
  return value;
}

function capturedVersion(
  manifest: JsonObject,
  path: string,
  currentVersion: string | null,
): string {
  const version = manifest.version;
  if (typeof version !== "string") throw unsupported(`${path} requires a string version.`, path);
  if (currentVersion !== null) {
    if (version !== currentVersion)
      throw divergent(
        `${path} version ${version} does not match the captured current version ${currentVersion}.`,
        path,
      );
    return version;
  }
  if (version !== "0.0.0" && version !== "0.1.0")
    throw divergent(`${path} requires a 0.0.0 or 0.1.0 version during bootstrap.`, path);
  return version;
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
    throw unsupported(`Unsupported local dependency version: ${value}.`);
  return `${match[1] ?? ""}${match[2] ?? ""}${next}`;
}

function localRanges(
  deps: JsonObject,
  members: ReadonlyMap<string, unknown>,
  versions: { previous: string; next: string },
  path: string,
): [string, string][] {
  const updated: [string, string][] = [];
  for (const [name, value] of Object.entries(deps)) {
    if (!members.has(name)) continue;
    if (typeof value !== "string")
      throw unsupported(`Invalid local dependency ${name} in ${path}.`, path);
    updated.push([name, rangeVersion(value, versions.previous, versions.next)]);
  }
  return updated;
}

type RepoPath = (relative: string) => string;

interface WorkspaceMember {
  /** Workspace-relative manifest path, for example "packages/foo/package.json". */
  readonly path: string;
  readonly name: string;
  readonly source: string;
  readonly data: JsonObject;
}

interface Workspace {
  /** Workspace-relative manifest paths, root first. */
  readonly paths: readonly string[];
  /** Workspace members keyed by package name. */
  readonly members: ReadonlyMap<string, WorkspaceMember>;
  readonly versions: { previous: string; next: string };
}

function workspaceKey(path: string): string {
  return path === "package.json" ? "" : path.slice(0, -"/package.json".length);
}

function updateMember(member: WorkspaceMember, workspace: Workspace, repoPath: RepoPath): string {
  const { versions } = workspace;
  // Member versions are pre-validated while the workspace is assembled, so the
  // frozen transform below cannot reject them and never throws here.
  let updated = updatePackageVersion(member.source, {
    currentVersion: versions.previous,
    nextVersion: versions.next,
  }).content;
  for (const field of dependencyFields) {
    const deps = member.data[field];
    if (deps === undefined) continue;
    if (!record(deps))
      throw unsupported(`Invalid ${field} in ${repoPath(member.path)}.`, repoPath(member.path));
    for (const [name, value] of localRanges(
      deps,
      workspace.members,
      versions,
      repoPath(member.path),
    ))
      updated = replaceJsonValue(
        updated,
        [field, name],
        JSON.stringify(value),
        `${repoPath(member.path)} ${field} ${name}`,
      );
  }

  return updated;
}

function updatedManifests(
  workspace: Workspace,
  repoPath: (path: string) => string,
): VersionFileChange[] {
  const files: VersionFileChange[] = [];
  for (const member of [...workspace.members.values()].toSorted((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  )) {
    const updated = updateMember(member, workspace, repoPath);
    if (updated !== member.source) files.push({ path: repoPath(member.path), content: updated });
  }
  return files;
}

function updateLockDependencies(
  entry: JsonObject,
  workspace: Workspace,
  source: string,
  path: string,
  basePath: readonly string[],
): string {
  let updated = source;
  for (const field of dependencyFields) {
    const deps = entry[field];
    if (deps === undefined) continue;
    if (!record(deps)) throw unsupported(`Invalid ${field} dependencies in ${path}.`, path);
    for (const [name, value] of localRanges(deps, workspace.members, workspace.versions, path))
      updated = replaceJsonValue(
        updated,
        [...basePath, field, name],
        JSON.stringify(value),
        `${path} ${field} ${name}`,
      );
  }
  return updated;
}

function bunVersion(
  updated: string,
  entry: JsonObject,
  workspace: Workspace,
  key: string,
  path: string,
): string {
  if (entry.version !== undefined) {
    if (entry.version !== workspace.versions.previous)
      throw divergent(`Stale Bun workspace entry ${key === "" ? "." : key}.`, path);
    updated = replaceJsonValue(
      updated,
      ["workspaces", key, "version"],
      JSON.stringify(workspace.versions.next),
      `${path} workspace ${key === "" ? "." : key} version`,
    );
  }

  return updated;
}

function updateBunLock(source: string, workspace: Workspace, path: string): string {
  const lock = parseJsonc(source, path, path);
  const lockfileVersion = Number(lock.lockfileVersion);
  if (![1, 2].includes(lockfileVersion) || !record(lock.workspaces))
    throw unsupported("Unsupported Bun lockfile.", path);
  const workspaces = lock.workspaces;
  let updated = source;
  for (const relative of [...workspace.paths].toSorted()) {
    const key = workspaceKey(relative);
    const entry = workspaces[key];
    if (!record(entry))
      throw unsupported(`Missing Bun workspace entry ${key === "" ? "." : key}.`, path);
    updated = bunVersion(updated, entry, workspace, key, path);
    updated = updateLockDependencies(entry, workspace, updated, path, ["workspaces", key]);
  }
  return updated;
}

function legacyLinkMatches(link: unknown, version: unknown): boolean {
  return (
    record(link) &&
    link.link === true &&
    typeof link.resolved === "string" &&
    version === `file:${link.resolved}`
  );
}

function updateLegacyDependencies(
  updated: string,
  dependencies: JsonObject,
  packages: JsonObject,
  workspace: Workspace,
  path: string,
): string {
  for (const [name, legacy] of Object.entries(dependencies)) {
    if (!workspace.members.has(name) || !record(legacy) || !record(legacy.requires)) continue;
    if (!legacyLinkMatches(packages[`node_modules/${name}`], legacy.version)) continue;
    for (const [dependency, value] of localRanges(
      legacy.requires,
      workspace.members,
      workspace.versions,
      path,
    ))
      updated = replaceJsonValue(
        updated,
        ["dependencies", name, "requires", dependency],
        JSON.stringify(value),
        `${path} legacy dependency ${name} requires ${dependency}`,
      );
  }

  return updated;
}

function npmPackages(source: string, workspace: Workspace, path: string) {
  const lock = parseJsonObject(source, path, path);
  const lockfileVersion = Number(lock.lockfileVersion);
  if (![2, 3].includes(lockfileVersion) || !record(lock.packages))
    throw unsupported(`Invalid or stale ${path}.`, path);
  if (lock.version !== workspace.versions.previous)
    throw divergent(
      `Stale ${path} root version. Regenerate and commit the lockfile before retrying.`,
      path,
    );
  const packages = lock.packages;

  return { lock, packages, lockfileVersion };
}

function updateNpmWorkspaceLock(source: string, workspace: Workspace, path: string): string {
  const { lock, packages, lockfileVersion } = npmPackages(source, workspace, path);
  let updated = replaceJsonValue(
    source,
    ["version"],
    JSON.stringify(workspace.versions.next),
    `${path} root version`,
  );
  for (const relative of [...workspace.paths].toSorted()) {
    const key = workspaceKey(relative);
    const entry = packages[key];
    if (!record(entry) || entry.version !== workspace.versions.previous)
      throw divergent(`Missing or stale ${path} workspace entry ${key === "" ? "." : key}.`, path);
    updated = replaceJsonValue(
      updated,
      ["packages", key, "version"],
      JSON.stringify(workspace.versions.next),
      `${path} workspace ${key === "" ? "." : key} version`,
    );
    updated = updateLockDependencies(entry, workspace, updated, path, ["packages", key]);
  }
  if (lockfileVersion === 2 && record(lock.dependencies)) {
    updated = updateLegacyDependencies(updated, lock.dependencies, packages, workspace, path);
  }
  return updated;
}

type PnpmSpecifier = {
  readonly location: readonly string[];
  readonly original: string;
  readonly updated: string;
};

function linkTarget(importer: string, version: string): string | null {
  const segments = importer === "." ? [] : importer.split("/");
  for (const part of version.slice("link:".length).split("/")) {
    if (part === ".") continue;
    if (part === "") return null;
    if (part !== "..") segments.push(part);
    else if (!segments.pop()) return null;
  }
  return segments.join("/") || ".";
}

function localPnpmSpecifier(
  entry: unknown,
  name: string,
  key: string,
  path: string,
): { entry: JsonObject; specifier: string } {
  if (
    !record(entry) ||
    typeof entry.specifier !== "string" ||
    typeof entry.version !== "string" ||
    !entry.version.startsWith("link:")
  )
    throw unsupported(`Invalid pnpm local lock entry ${name} in ${key}.`, path);
  return { entry, specifier: entry.specifier };
}

function pnpmFieldSpecifiers(
  deps: unknown,
  key: string,
  field: string,
  workspace: Workspace,
  path: string,
): PnpmSpecifier[] {
  const changes: PnpmSpecifier[] = [];
  if (deps === undefined) return changes;
  if (!record(deps)) throw unsupported("Invalid pnpm dependencies.", path);
  for (const [name, lockEntry] of Object.entries(deps)) {
    const member = workspace.members.get(name);
    if (!member) continue;
    const { entry, specifier } = localPnpmSpecifier(lockEntry, name, key, path);
    if (
      typeof entry.version !== "string" ||
      linkTarget(key, entry.version) !== (workspaceKey(member.path) || ".")
    )
      throw unsupported(`Wrong local pnpm link for ${name} in ${key}.`, path);
    const updated = rangeVersion(specifier, workspace.versions.previous, workspace.versions.next);
    if (updated !== specifier)
      changes.push({
        location: ["importers", key, field, name, "specifier"],
        original: specifier,
        updated,
      });
  }
  return changes;
}

function managerConfigOnly(importers: JsonObject): boolean {
  const importer = importers["."];
  if (Object.keys(importers).length !== 1 || !record(importer)) return false;
  const keys = Object.keys(importer);
  return (
    keys.length > 0 &&
    keys.every((key) => key === "configDependencies" || key === "packageManagerDependencies")
  );
}

function assertDualPnpmLayout(config: JsonObject, project: JsonObject, path: string): void {
  const containsConfig = Object.values(project).some(
    (importer) =>
      record(importer) &&
      ("configDependencies" in importer || "packageManagerDependencies" in importer),
  );
  if (!managerConfigOnly(config) || containsConfig)
    throw unsupported("Unsupported pnpm lockfile document layout.", path);
}

function checkImporter(
  declared: unknown,
  locked: unknown,
  workspace: Workspace,
  key: string,
  path: string,
): void {
  for (const name of workspace.members.keys()) {
    const requested = record(declared) ? declared[name] : undefined;
    const entry = record(locked) ? locked[name] : undefined;
    if (requested === undefined && entry === undefined) continue;
    if (!record(entry) || entry.specifier !== requested)
      throw unsupported(`Inconsistent local pnpm dependency ${name} in ${key}.`, path);
  }
}

function pnpmProject(source: string, path: string) {
  const documents = parseAllDocuments(source);

  if (documents.length < 1 || documents.length > 2 || documents.some((doc) => doc.errors.length))
    throw unsupported("Invalid pnpm lockfile documents.", path);

  const locks: unknown[] = documents.map((doc) => doc.toJS());
  const importers = locks.map((lock) => {
    if (!record(lock) || !record(lock.importers)) throw unsupported("Invalid pnpm lockfile.", path);
    return lock.importers;
  });

  const config = importers[0];
  const project = importers[1];

  if (config === undefined) throw unsupported("Invalid pnpm lockfile.", path);
  if (project) assertDualPnpmLayout(config, project, path);

  const document = documents[project ? 1 : 0];

  return { document, projectImporters: project ?? config };
}

function updatePnpmLock(source: string, workspace: Workspace, path: string): string {
  const { document, projectImporters } = pnpmProject(source, path);
  const owned = new Map(
    [...workspace.members.values()].map((member) => [workspaceKey(member.path) || ".", member]),
  );

  if (Object.keys(projectImporters).length !== owned.size)
    throw unsupported("Missing or unexpected pnpm workspace importers.", path);
  const changes = Object.entries(projectImporters).flatMap(([key, importer]) => {
    const owner = owned.get(key);
    if (!owner) throw unsupported(`Unowned pnpm importer ${key}.`, path);
    if (!record(importer)) throw unsupported("Invalid pnpm importer.", path);
    return pnpmDependencyFields.flatMap((field) => {
      const declared = owner.data[field];
      const locked = importer[field];
      checkImporter(declared, locked, workspace, key, path);
      return pnpmFieldSpecifiers(locked, key, field, workspace, path);
    });
  });

  if (!changes.length) return source;

  const positioned = changes.map((change) => {
    const node = document?.getIn(change.location, true);
    if (!isScalar(node) || !node.range)
      throw unsupported("Unsupported pnpm specifier layout.", path);
    return { change, start: node.range[0], end: node.range[1] };
  });

  let updated = source;
  for (const { change, start, end } of positioned.toSorted(
    (left, right) => right.start - left.start,
  )) {
    const original = source.slice(start, end);
    const allowed = [change.original, `'${change.original}'`, JSON.stringify(change.original)];
    if (!allowed.includes(original)) throw unsupported("Unsupported pnpm specifier layout.", path);
    const quote = original.startsWith("'") ? "'" : original.startsWith('"') ? '"' : "";
    updated = updated.slice(0, start) + quote + change.updated + quote + updated.slice(end);
  }

  return updated;
}

function stringEnd(source: string, start: number): number {
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === "\\") index++;
    else if (source[index] === '"') return index + 1;
  }
  return source.length;
}

function readComment(source: string, start: number, path: string) {
  if (source[start + 1] === "/") {
    const end = source.indexOf("\n", start + 2);
    return { end: end < 0 ? source.length : end, separator: "\n" };
  }
  if (source[start + 1] !== "*") return null;
  const end = source.indexOf("*/", start + 2);
  if (end < 0) throw unsupported("Unterminated Bun lockfile comment.", path);
  return { end: end + 1, separator: " " };
}

function trailingComma(source: string, index: number): boolean {
  let look = index + 1;
  while (look < source.length && /\s/u.test(source[look] ?? "")) look++;
  return source[look] === "]" || source[look] === "}";
}

/** Bun's text lockfile is JSON with comments and optional trailing commas. */
function parseJsonc(source: string, path: string, label: string): JsonObject {
  let result = "";
  for (let index = 0; index < source.length; index++) {
    const char = source[index] ?? "";
    if (char === '"') {
      const next = stringEnd(source, index);
      result += source.slice(index, next);
      index = next - 1;
      continue;
    }
    const comment = char === "/" ? readComment(source, index, path) : null;
    if (comment) {
      result += comment.separator;
      index = comment.end;
      continue;
    }
    if (char !== "," || !trailingComma(source, index)) result += char;
  }
  return parseJsonObject(result, path, label);
}

function workspacePatterns(
  manifest: JsonObject,
  pnpm: string | null,
  pnpmPath: string,
): readonly string[] | null {
  const workspaces = manifest.workspaces;
  let patterns: unknown = record(workspaces) ? workspaces.packages : workspaces;
  if (pnpm !== null) {
    let yaml: unknown;
    try {
      yaml = parseYaml(pnpm);
    } catch {
      throw unsupported("Invalid pnpm workspace configuration.", pnpmPath);
    }
    if (!record(yaml)) throw unsupported("Invalid pnpm workspace configuration.", pnpmPath);
    if (
      patterns !== undefined &&
      yaml.packages !== undefined &&
      JSON.stringify(patterns) !== JSON.stringify(yaml.packages)
    )
      throw unsupported("Conflicting workspace definitions.", pnpmPath);
    patterns ??= yaml.packages;
  }
  if (patterns === undefined) return null;
  return assertSafeWorkspacePatterns(patterns, "workspace member patterns");
}

interface NodeLocks {
  readonly npm: string | null;
  readonly shrinkwrap: string | null;
  readonly bunLock: string | null;
  readonly pnpmLock: string | null;
  readonly pnpmWorkspaceSource: string | null;
}

function workspacePaths(input: EcosystemInput, patterns: readonly string[], repoPath: RepoPath) {
  const prefix = input.root;
  const memberPaths = new Set<string>(["package.json"]);
  for (const pattern of patterns) {
    if (pattern === ".") continue;
    const matched = expandWorkspaceManifests(pattern, prefix, input.paths, "package.json");
    if (!matched.length)
      throw unsupported(`Workspace pattern matches no package: ${pattern}.`, repoPath(pattern));
    for (const path of matched) memberPaths.add(path.slice(prefix === "" ? 0 : prefix.length + 1));
  }
  if (memberPaths.size > maxWorkspaceMembers) throw unsupported("Too many workspace packages.");

  return memberPaths;
}

function rejectMemberLocks(input: EcosystemInput, relative: string, repoPath: RepoPath): void {
  if (relative !== "package.json") {
    const directory = workspaceKey(relative);
    for (const lock of [
      "package-lock.json",
      "npm-shrinkwrap.json",
      "bun.lock",
      "bun.lockb",
      "pnpm-lock.yaml",
    ]) {
      const memberLock = repoPath(`${directory}/${lock}`);
      if (input.read(memberLock) !== null)
        throw unsupported("A member lockfile would be outside the shared lock update.", memberLock);
    }
  }
}

function validateMemberVersion(
  data: JsonObject,
  relative: string,
  versions: Workspace["versions"],
  repoPath: RepoPath,
): void {
  const memberVersion = data.version;
  if (typeof memberVersion !== "string")
    throw unsupported(`${repoPath(relative)} requires a string version.`, repoPath(relative));
  if (memberVersion !== versions.previous)
    throw divergent(
      `${repoPath(relative)} version ${memberVersion} does not match the captured current version ${versions.previous}.`,
      repoPath(relative),
    );
}

function collectWorkspace(
  input: EcosystemInput,
  manifestSource: string,
  memberPaths: Set<string>,
  versions: Workspace["versions"],
  repoPath: RepoPath,
): Workspace {
  const byPath = new Map<string, WorkspaceMember>();
  const names = new Set<string>();
  for (const relative of [...memberPaths].toSorted()) {
    const source = relative === "package.json" ? manifestSource : input.read(repoPath(relative));
    if (source === null)
      throw unsupported(
        `Tracked member manifest is missing: ${repoPath(relative)}.`,
        repoPath(relative),
      );
    rejectMemberLocks(input, relative, repoPath);
    const data = parseJsonObject(source, repoPath(relative), repoPath(relative));
    const name = data.name;
    if (typeof name !== "string" || name === "" || names.has(name))
      throw unsupported(
        `Missing or duplicate package name in ${repoPath(relative)}.`,
        repoPath(relative),
      );
    validateMemberVersion(data, relative, versions, repoPath);
    names.add(name);
    byPath.set(relative, { path: relative, name, source, data });
  }

  const members = new Map<string, WorkspaceMember>();
  for (const member of byPath.values()) members.set(member.name, member);

  return { paths: [...byPath.keys()].toSorted(), members, versions };
}

function planWorkspace(
  input: EcosystemInput,
  manifest: JsonObject,
  patterns: readonly string[],
  locks: NodeLocks,
  manifestSource: string,
): EcosystemPlan {
  const { repoPath } = ecosystemReader(input);
  const versions = {
    previous: capturedVersion(manifest, repoPath("package.json"), input.currentVersion),
    next: input.nextVersion,
  };

  const memberPaths = workspacePaths(input, patterns, repoPath);
  const workspace = collectWorkspace(input, manifestSource, memberPaths, versions, repoPath);
  const files: VersionFileChange[] = updatedManifests(workspace, repoPath);

  const { npm, shrinkwrap, bunLock, pnpmLock } = locks;
  const npmLock = npm !== null ? npm : shrinkwrap;
  if (bunLock !== null) {
    const updated = updateBunLock(bunLock, workspace, repoPath("bun.lock"));
    if (updated !== bunLock) files.push({ path: repoPath("bun.lock"), content: updated });
  }
  if (npmLock !== null) {
    const lockRelative = npm !== null ? "package-lock.json" : "npm-shrinkwrap.json";
    const updated = updateNpmWorkspaceLock(npmLock, workspace, repoPath(lockRelative));
    if (updated !== npmLock) files.push({ path: repoPath(lockRelative), content: updated });
  }
  if (pnpmLock !== null) {
    const updated = updatePnpmLock(pnpmLock, workspace, repoPath("pnpm-lock.yaml"));
    if (updated !== pnpmLock) files.push({ path: repoPath("pnpm-lock.yaml"), content: updated });
  }
  return { present: true, capturedVersion: versions.previous, files };
}

function checkNpmRoot(parsed: JsonObject, captured: string, lockPath: string): void {
  const lockfileVersion = parsed.lockfileVersion;
  if (typeof lockfileVersion !== "number" || ![1, 2, 3].includes(lockfileVersion))
    throw unsupported(
      `${lockPath} requires npm lockfile format 1, 2, or 3. Regenerate and commit the lockfile before retrying.`,
      lockPath,
    );
  if (lockfileVersion === 1 && "packages" in parsed)
    throw unsupported(
      `${lockPath} format 1 must not contain a packages object. Regenerate and commit the lockfile before retrying.`,
      lockPath,
    );
  if (parsed.version !== captured)
    throw divergent(
      `${lockPath} root version must match package.json. Regenerate and commit the lockfile before retrying.`,
      lockPath,
    );
  if (lockfileVersion !== 1) {
    const packages = parsed.packages;
    const rootPackage = record(packages) ? packages[""] : undefined;
    if (!record(rootPackage) || rootPackage.version !== captured)
      throw divergent(
        `${lockPath} root version must match package.json. Regenerate and commit the lockfile before retrying.`,
        lockPath,
      );
  }
}

function planSinglePackage(
  input: EcosystemInput,
  manifest: JsonObject,
  manifestSource: string,
  npm: string | null,
  shrinkwrap: string | null,
): EcosystemPlan {
  const { repoPath } = ecosystemReader(input);
  const captured = capturedVersion(manifest, repoPath("package.json"), input.currentVersion);
  const plan = { currentVersion: input.currentVersion, nextVersion: input.nextVersion };
  const files: VersionFileChange[] = [];

  const update = updatePackageVersion(manifestSource, plan);
  if (update.content !== manifestSource)
    files.push({ path: repoPath("package.json"), content: update.content });

  const lock = npm ?? shrinkwrap;
  const lockRelative = npm !== null ? "package-lock.json" : "npm-shrinkwrap.json";
  if (lock !== null) {
    const lockPath = repoPath(lockRelative);
    const parsed = parseJsonObject(lock, lockPath, lockPath);
    checkNpmRoot(parsed, captured, lockPath);
    const updated = updateNpmLockVersion(lock, lockRelative, captured, plan);
    if (updated !== lock) files.push({ path: lockPath, content: updated });
  }

  return { present: true, capturedVersion: captured, files };
}

function absentNode(locks: NodeLocks, repoPath: RepoPath): EcosystemPlan {
  if (locks.pnpmLock !== null || locks.pnpmWorkspaceSource !== null) {
    const path = locks.pnpmLock !== null ? "pnpm-lock.yaml" : "pnpm-workspace.yaml";
    throw unsupported("A pnpm lockfile or workspace requires package.json.", repoPath(path));
  }
  if (locks.npm !== null || locks.shrinkwrap !== null || locks.bunLock !== null) {
    const path =
      locks.npm !== null
        ? "package-lock.json"
        : locks.shrinkwrap !== null
          ? "npm-shrinkwrap.json"
          : "bun.lock";
    throw unsupported("A package lockfile requires package.json.", repoPath(path));
  }
  return { present: false, capturedVersion: null, files: [] };
}

function nodePatterns(manifest: JsonObject, locks: NodeLocks, repoPath: RepoPath) {
  const { pnpmLock, pnpmWorkspaceSource } = locks;
  const patterns = workspacePatterns(
    manifest,
    pnpmWorkspaceSource,
    repoPath("pnpm-workspace.yaml"),
  );
  if (pnpmLock !== null && pnpmWorkspaceSource === null)
    throw unsupported(
      "A pnpm lockfile requires pnpm-workspace.yaml; refusing to ignore its importers.",
      repoPath("pnpm-lock.yaml"),
    );
  if (pnpmWorkspaceSource !== null && patterns === null)
    throw unsupported(
      "The pnpm workspace has no package patterns; refusing to ignore its configuration.",
      repoPath("pnpm-workspace.yaml"),
    );

  return patterns;
}

/** Plan the Node ecosystem: one package or a shared workspace with its lockfiles. */
export function planNodeEcosystem(input: EcosystemInput): EcosystemPlan {
  const { repoPath, get } = ecosystemReader(input);

  const manifestSource = get("package.json");
  const npm = get("package-lock.json");
  const shrinkwrap = get("npm-shrinkwrap.json");
  const bunLock = get("bun.lock");
  const pnpmLock = get("pnpm-lock.yaml");
  const pnpmWorkspaceSource = get("pnpm-workspace.yaml");
  if (get("bun.lockb") !== null)
    throw unsupported(
      "Binary bun.lockb is unsupported; migrate to bun.lock first.",
      repoPath("bun.lockb"),
    );
  if (npm !== null && shrinkwrap !== null)
    throw unsupported("Only one npm lockfile is supported.", repoPath("package-lock.json"));
  const locks = { npm, shrinkwrap, bunLock, pnpmLock, pnpmWorkspaceSource };
  if (manifestSource === null) return absentNode(locks, repoPath);

  const manifest = parseJsonObject(
    manifestSource,
    repoPath("package.json"),
    repoPath("package.json"),
  );
  const patterns = nodePatterns(manifest, locks, repoPath);
  if (patterns === null && bunLock === null)
    return planSinglePackage(input, manifest, manifestSource, npm, shrinkwrap);
  // A Bun lock without explicit members describes the root package only.
  return planWorkspace(input, manifest, patterns ?? [], locks, manifestSource);
}
