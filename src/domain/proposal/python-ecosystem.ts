import { createHash } from "node:crypto";

import { getStaticTOMLValue, parseTOML, traverseNodes } from "toml-eslint-parser";
import type { AST as TomlAST } from "toml-eslint-parser";

import {
  applyTextEdits,
  keyPath,
  lockPackageVersion,
  lockPackages,
  record,
  updatePyprojectVersion,
  VersionFilesError,
} from "../versions/version-adapters.ts";
import { updateUvLockVersion } from "../versions/uv-version.ts";
import {
  updateProjectRequirements,
  updateUvLockRequirements,
  updateUvRequirements,
  uvSources,
} from "../versions/python-requirements.ts";
import { VersionScopeError } from "./errors.ts";
import { assertSafeWorkspacePatterns, expandWorkspaceManifests } from "./workspace-patterns.ts";
import type { EcosystemInput, EcosystemPlan, VersionFileChange } from "./scope.ts";

const normalizeName = (name: string) => name.toLowerCase().replace(/[-_.]+/gu, "-");
const maxUvWorkspaceMembers = 200;

type JsonObject = Record<string, unknown>;

function unsupported(detail: string, path?: string): VersionScopeError {
  return new VersionScopeError("layout-unsupported", detail, path);
}

function divergent(detail: string, path: string): VersionScopeError {
  return new VersionScopeError("version-divergent", detail, path);
}

function ambiguous(detail: string, path?: string): VersionScopeError {
  return new VersionScopeError("version-ambiguous", detail, path);
}

function parseToml(source: string, path: string): ReturnType<typeof parseTOML> {
  try {
    return parseTOML(source);
  } catch {
    throw unsupported(`${path} must be valid TOML.`, path);
  }
}

function staticVersionField(node: TomlAST.TOMLKeyValue): boolean {
  const path = keyPath(node);
  const serialized = JSON.stringify(path);
  return serialized === '["project","version"]' || serialized === '["tool","poetry","version"]';
}

/** Validate every static Python version field of one manifest against the captured version. */
function staticPythonVersion(source: string, path: string, currentVersion: string | null): string {
  const ast = parseToml(source, path);
  const data: unknown = getStaticTOMLValue(ast);
  if (!record(data)) throw unsupported(`${path} must be a TOML table.`, path);
  if (
    record(data.project) &&
    Array.isArray(data.project.dynamic) &&
    data.project.dynamic.includes("version")
  )
    throw unsupported(
      "Dynamic Python versions are unsupported; configure a static project.version or tool.poetry.version without executing a backend.",
      path,
    );
  const versions: string[] = [];
  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== "TOMLKeyValue" || !staticVersionField(node)) return;
      const value = getStaticTOMLValue(node.value);
      if (typeof value !== "string")
        throw unsupported("Python versions must be static string literals.", path);
      versions.push(value);
    },
    leaveNode() {},
  });
  if (!versions.length)
    throw unsupported(
      `${path} requires static project.version or tool.poetry.version; dynamic/backend-derived versions are not inferred.`,
      path,
    );
  if (new Set(versions).size > 1)
    throw ambiguous("Python version fields disagree; align them before planning.", path);
  const version = versions[0] ?? "";
  if (currentVersion !== null) {
    if (version !== currentVersion)
      throw divergent(
        `${path} version ${version} does not match the captured current version ${currentVersion}.`,
        path,
      );
  } else if (version !== "0.0.0" && version !== "0.1.0")
    throw divergent(`${path} requires a 0.0.0 or 0.1.0 version during bootstrap.`, path);
  return version;
}

function rewritePyproject(
  source: string,
  plan: { currentVersion: string | null; nextVersion: string },
  path: string,
): string {
  try {
    return updatePyprojectVersion(source, plan).content;
  } catch (error) {
    if (error instanceof VersionFilesError) throw unsupported(error.message, path);
    throw error;
  }
}

/**
 * Classify rejections from the frozen uv.lock transform. Its stale-lock messages
 * are stable V1 contract text; anything else describes an unsupported layout.
 */
function mapUvLockError(error: unknown, path: string): VersionScopeError {
  if (error instanceof VersionFilesError) {
    const message = error.message;
    if (
      message.includes("disagrees with pyproject.toml") ||
      message.includes("matching root project entry")
    )
      return divergent(message, path);
    return unsupported(message, path);
  }
  if (error instanceof VersionScopeError) return error;
  throw error;
}

function mapRequirementsError(error: unknown, path: string): VersionScopeError {
  if (error instanceof VersionScopeError) return error;
  if (error instanceof Error && /Ambiguous uv workspace sources/u.test(error.message))
    return ambiguous(error.message, path);
  if (error instanceof VersionFilesError) return unsupported(error.message, path);
  throw error;
}

interface PlanContext {
  readonly input: EcosystemInput;
  readonly repoPath: (relative: string) => string;
  readonly get: (relative: string) => string | null;
}

function planSingleProject(
  context: PlanContext,
  manifestSource: string,
  uvLock: string | null,
): EcosystemPlan {
  const { input, repoPath } = context;
  const manifestPath = repoPath("pyproject.toml");
  const captured = staticPythonVersion(manifestSource, manifestPath, input.currentVersion);
  const plan = { currentVersion: input.currentVersion, nextVersion: input.nextVersion };
  const files: VersionFileChange[] = [];
  const updated = rewritePyproject(manifestSource, plan, manifestPath);
  if (updated !== manifestSource) files.push({ path: manifestPath, content: updated });
  if (uvLock !== null) {
    const lockPath = repoPath("uv.lock");
    let updatedLock: string;
    try {
      updatedLock = updateUvLockVersion(
        manifestSource,
        uvLock,
        { version: captured, content: updated },
        plan,
      );
    } catch (error) {
      throw mapUvLockError(error, lockPath);
    }
    if (updatedLock !== uvLock) files.push({ path: lockPath, content: updatedLock });
  }
  return { present: true, capturedVersion: captured, files };
}

function uvWorkspaceMembers(
  context: PlanContext,
  manifestSource: string,
  rootData: JsonObject,
  patterns: readonly string[],
  paths: Set<string>,
  output: Map<string, string>,
  members: Map<string, { path: string; version: string }>,
): void {
  const { input, repoPath, get } = context;
  for (const pattern of patterns) {
    if (pattern === ".") continue;
    const matched = expandWorkspaceManifests(pattern, input.root, input.paths, "pyproject.toml");
    if (!matched.length)
      throw unsupported(`uv workspace pattern matches no manifest: ${pattern}.`, repoPath(pattern));
    for (const path of matched)
      paths.add(path.slice(input.root === "" ? 0 : input.root.length + 1));
  }
  if (record(rootData.project) && typeof rootData.project.version === "string")
    paths.add("pyproject.toml");
  if (paths.size > maxUvWorkspaceMembers)
    throw unsupported("Too many uv workspace members.", repoPath("pyproject.toml"));

  for (const relative of [...paths].toSorted()) {
    const text = relative === "pyproject.toml" ? manifestSource : get(relative);
    if (text === null)
      throw unsupported(
        `Tracked member manifest is missing: ${repoPath(relative)}.`,
        repoPath(relative),
      );
    const data: unknown = getStaticTOMLValue(parseToml(text, repoPath(relative)));
    if (!record(data) || !record(data.project) || typeof data.project.name !== "string")
      throw unsupported(
        `Workspace member lacks a static project name: ${repoPath(relative)}.`,
        repoPath(relative),
      );
    const name = normalizeName(data.project.name);
    if (members.has(name))
      throw unsupported(`Duplicate uv workspace name: ${name}.`, repoPath(relative));
    const version = staticPythonVersion(text, repoPath(relative), input.currentVersion);
    const updated = rewritePyproject(
      text,
      {
        currentVersion: input.currentVersion,
        nextVersion: input.nextVersion,
      },
      repoPath(relative),
    );
    members.set(name, {
      path: relative === "pyproject.toml" ? "." : relative.slice(0, -"/pyproject.toml".length),
      version,
    });
    if (updated !== text) output.set(relative, updated);
  }
}

function updateUvWorkspaceLock(
  lockText: string,
  members: ReadonlyMap<string, { path: string; version: string }>,
  previousVersion: string,
  nextVersion: string,
  path: string,
): string {
  const ast = parseToml(lockText, path);
  const lock: unknown = getStaticTOMLValue(ast);
  if (!record(lock) || lock.version !== 1 || !Array.isArray(lock.package))
    throw unsupported("Unsupported uv lockfile.", path);
  const packages = lockPackages(lock, "Unsupported uv lockfile.");
  const found = new Set<string>();
  const edits: { start: number; end: number; replacement: string }[] = [];
  for (const [index, entry] of packages.entries()) {
    if (!record(entry) || typeof entry.name !== "string" || !record(entry.source))
      throw unsupported("Malformed uv lock package.", path);
    const name = normalizeName(entry.name);
    const member = members.get(name);
    const location = entry.source.editable ?? entry.source.virtual;
    if (!member || location === undefined) {
      if (!member && typeof location === "string")
        throw unsupported(`Unrecognized local uv lock package: ${entry.name}.`, path);
      continue;
    }
    if (found.has(name) || location !== member.path || entry.version !== member.version)
      throw divergent(
        `uv lock does not match workspace member ${name}. Regenerate and commit uv.lock before retrying.`,
        path,
      );
    found.add(name);
    const value = lockPackageVersion(
      ast,
      index,
      "Malformed uv lock table.",
      `Missing uv lock version: ${name}`,
    );
    const [start, end] = value.range;
    const quote = lockText[start];
    if (quote !== '"' && quote !== "'")
      throw unsupported("Unsupported uv lock version quoting.", path);
    edits.push({ start, end, replacement: `${quote}${nextVersion}${quote}` });
  }
  if (found.size !== members.size)
    throw divergent(
      "uv lock omits workspace members. Regenerate and commit uv.lock before retrying.",
      path,
    );
  const updated = applyTextEdits(lockText, edits);
  return updateUvLockRequirements(updated, members, previousVersion, nextVersion);
}

function planUvWorkspace(
  context: PlanContext,
  manifestSource: string,
  rootData: JsonObject,
  uvWorkspace: JsonObject,
  uvLock: string | null,
): EcosystemPlan {
  const { input, repoPath, get } = context;
  const manifestPath = repoPath("pyproject.toml");
  if (
    !Array.isArray(uvWorkspace.members) ||
    !uvWorkspace.members.length ||
    (uvWorkspace.exclude !== undefined &&
      (!Array.isArray(uvWorkspace.exclude) || uvWorkspace.exclude.length))
  )
    throw unsupported("Unsupported uv workspace members or exclusions.", manifestPath);
  const patterns = assertSafeWorkspacePatterns(uvWorkspace.members, "uv workspace member patterns");

  const paths = new Set<string>();
  const output = new Map<string, string>();
  const members = new Map<string, { path: string; version: string }>();
  uvWorkspaceMembers(context, manifestSource, rootData, patterns, paths, output, members);

  const previousVersion = input.currentVersion ?? members.values().next().value?.version;
  if (previousVersion === undefined)
    throw unsupported("Workspace has no captured version.", manifestPath);

  const rootSources = uvSources(manifestSource);
  for (const relative of [...new Set([...paths, "pyproject.toml"])].toSorted()) {
    const original = relative === "pyproject.toml" ? manifestSource : get(relative);
    if (original === null)
      throw unsupported(
        `Tracked member manifest is missing: ${repoPath(relative)}.`,
        repoPath(relative),
      );
    const versioned = output.get(relative) ?? original;
    let updated: string;
    try {
      updated = updateUvRequirements(
        versioned,
        new Set(members.keys()),
        previousVersion,
        input.nextVersion,
        relative === "pyproject.toml" ? undefined : rootSources,
      );
    } catch (error) {
      throw mapRequirementsError(error, repoPath(relative));
    }
    if (updated !== original) output.set(relative, updated);
  }

  if (uvLock === null)
    throw unsupported(
      "A uv workspace requires uv.lock. Regenerate and commit uv.lock before retrying.",
      repoPath("uv.lock"),
    );
  const updatedLock = updateUvWorkspaceLock(
    uvLock,
    members,
    previousVersion,
    input.nextVersion,
    repoPath("uv.lock"),
  );
  if (updatedLock !== uvLock) output.set("uv.lock", updatedLock);

  const files = [...output.entries()]
    .map(([relative, content]) => ({ path: repoPath(relative), content }))
    .toSorted((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return { present: true, capturedVersion: previousVersion, files };
}

function containsPathDependency(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsPathDependency);
  return (
    record(value) &&
    (typeof value.path === "string" || Object.values(value).some(containsPathDependency))
  );
}

function poetryPathDependencies(data: JsonObject, manifestPath: string): [string, unknown][] {
  const poetry = record(data.tool) && record(data.tool.poetry) ? data.tool.poetry : {};
  const dependencies = record(poetry.dependencies) ? poetry.dependencies : {};
  if (containsPathDependency(poetry.group) || containsPathDependency(poetry["dev-dependencies"]))
    throw unsupported(
      "Poetry path dependencies in dependency groups are unsupported.",
      manifestPath,
    );
  if (
    Object.values(dependencies).some(
      (value) => Array.isArray(value) && containsPathDependency(value),
    )
  )
    throw unsupported("Conditional Poetry path dependencies are unsupported.", manifestPath);
  return Object.entries(dependencies).filter(
    ([, value]) => record(value) && typeof value.path === "string",
  );
}

function poetryMemberPath(context: PlanContext, dependency: unknown): string {
  const { input, repoPath } = context;
  if (!record(dependency) || typeof dependency.path !== "string")
    throw unsupported("Invalid Poetry path dependency.", repoPath("pyproject.toml"));
  const path = dependency.path.replace(/^\.\//u, "");
  if (
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw unsupported(
      `Unsafe Poetry path dependency: ${dependency.path}.`,
      repoPath("pyproject.toml"),
    );
  return input.root === "" ? path : `${input.root}/${path}`;
}

function validatePoetryMember(
  text: string,
  name: string,
  members: ReadonlyMap<string, unknown>,
  manifestPath: string,
): void {
  const data: unknown = getStaticTOMLValue(parseToml(text, manifestPath));
  if (!record(data)) throw unsupported("Invalid Poetry path package.", manifestPath);
  const memberPoetry = record(data.tool) && record(data.tool.poetry) ? data.tool.poetry : {};
  const memberName =
    record(data.project) && typeof data.project.name === "string"
      ? data.project.name
      : memberPoetry.name;
  if (
    typeof memberName !== "string" ||
    normalizeName(memberName) !== normalizeName(name) ||
    members.has(normalizeName(name))
  )
    throw unsupported("Poetry path package name mismatch or duplicate.", manifestPath);
  if (
    record(memberPoetry.dependencies) &&
    Object.values(memberPoetry.dependencies).some(
      (value) => record(value) && typeof value.path === "string",
    )
  )
    throw unsupported("Nested Poetry path dependencies are unsupported.", manifestPath);
}

function pythonJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number")
    return JSON.stringify(value);
  if (typeof value === "string") {
    for (let index = 0; index < value.length; index++)
      if (value.charCodeAt(index) > 127)
        throw unsupported("Non-ASCII Poetry lock metadata is unsupported.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(pythonJson).join(", ")}]`;
  if (!record(value)) throw unsupported("Unsupported Poetry metadata in lock hash.");
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${pythonJson(key)}: ${pythonJson(value[key])}`)
    .join(", ")}}`;
}

function poetryHashPart(poetry: JsonObject, projectPart: JsonObject): JsonObject {
  const poetryPart: JsonObject = {};
  for (const key of ["dependencies", "source", "extras", "dev-dependencies", "group"]) {
    if (poetry[key] !== undefined) poetryPart[key] = poetry[key];
    else if (key !== "group" && !Object.keys(projectPart).length) poetryPart[key] = null;
  }
  return poetryPart;
}

/** The frozen Poetry 2.1 content-hash contract, verified against real Poetry. */
function poetryHash(data: JsonObject): string {
  const project = record(data.project) ? data.project : {};
  const poetry = record(data.tool) && record(data.tool.poetry) ? data.tool.poetry : {};
  const projectPart: JsonObject = {};
  for (const key of ["requires-python", "dependencies", "optional-dependencies"])
    if (project[key] !== undefined) projectPart[key] = project[key];
  const poetryPart = poetryHashPart(poetry, projectPart);
  const value = Object.keys(projectPart).length
    ? { project: projectPart, tool: { poetry: poetryPart } }
    : poetryPart;
  return createHash("sha256").update(pythonJson(value)).digest("hex");
}

export function poetryContentHash(source: string): string {
  const data: unknown = getStaticTOMLValue(parseTOML(source));
  if (!record(data)) throw unsupported("Invalid Python manifest.");
  return poetryHash(data);
}

function matchingPoetrySource(
  source: unknown,
  member: { path: string } | undefined,
  path: string,
): boolean {
  if (!member || !record(source) || source.type !== "directory") {
    if (!member && record(source) && source.type === "directory")
      throw unsupported("Unrecognized Poetry directory package.", path);
    return false;
  }
  return true;
}

function planPoetry(
  context: PlanContext,
  manifestSource: string,
  rootData: JsonObject,
  poetryLock: string,
): EcosystemPlan {
  const { input, repoPath, get } = context;
  const manifestPath = repoPath("pyproject.toml");
  const lockPath = repoPath("poetry.lock");
  const local = poetryPathDependencies(rootData, manifestPath);
  const captured = staticPythonVersion(manifestSource, manifestPath, input.currentVersion);
  const files: VersionFileChange[] = [];

  const rootUpdate = rewritePyproject(
    manifestSource,
    {
      currentVersion: input.currentVersion,
      nextVersion: input.nextVersion,
    },
    manifestPath,
  );
  const updatedManifest = updateProjectRequirements(
    rootUpdate,
    new Set(local.map(([name]) => normalizeName(name))),
    captured,
    input.nextVersion,
  );
  if (updatedManifest !== manifestSource)
    files.push({ path: manifestPath, content: updatedManifest });

  const members = new Map<string, { path: string; version: string }>();
  for (const [name, dependency] of local) {
    const relative = poetryMemberPath(context, dependency);
    const memberPath = `${relative}/pyproject.toml`;
    const text = get(`${relative}/pyproject.toml`);
    if (text === null)
      throw unsupported(
        `Poetry path dependency has no manifest: ${relative}.`,
        repoPath(memberPath),
      );
    validatePoetryMember(text, name, members, repoPath(memberPath));
    const version = staticPythonVersion(text, repoPath(memberPath), input.currentVersion);
    const updated = rewritePyproject(
      text,
      {
        currentVersion: input.currentVersion,
        nextVersion: input.nextVersion,
      },
      repoPath(memberPath),
    );
    members.set(normalizeName(name), {
      path: relative.slice(input.root === "" ? 0 : input.root.length + 1),
      version,
    });
    if (updated !== text) files.push({ path: repoPath(memberPath), content: updated });
  }

  const ast = parseToml(poetryLock, lockPath);
  const lock: unknown = getStaticTOMLValue(ast);
  if (
    !record(lock) ||
    !record(lock.metadata) ||
    lock.metadata["lock-version"] !== "2.1" ||
    !Array.isArray(lock.package)
  )
    throw unsupported("Poetry 2.1 lock is stale or unsupported.", lockPath);
  if (lock.metadata["content-hash"] !== poetryHash(rootData))
    throw divergent(
      "Poetry 2.1 lock is stale or unsupported. Regenerate and commit poetry.lock before retrying.",
      lockPath,
    );

  const packages = lockPackages(lock, "Poetry 2.1 lock is stale or unsupported.");
  const found = new Set<string>();
  const edits: { start: number; end: number; replacement: string }[] = [];
  for (const [index, entry] of packages.entries()) {
    if (!record(entry) || typeof entry.name !== "string")
      throw unsupported("Malformed Poetry lock package.", lockPath);
    const name = normalizeName(entry.name);
    const member = members.get(name);
    if (!matchingPoetrySource(entry.source, member, lockPath) || !member) continue;
    if (
      found.has(name) ||
      !record(entry.source) ||
      entry.source.url !== member.path ||
      entry.version !== member.version
    )
      throw divergent(`Poetry lock does not match ${name}.`, lockPath);
    found.add(name);
    const value = lockPackageVersion(
      ast,
      index,
      "Malformed Poetry lock table.",
      "Poetry lock package lacks version.",
    );
    const [start, end] = value.range;
    const quote = poetryLock[start];
    if (quote !== "'" && quote !== '"')
      throw unsupported("Unsupported Poetry version quote.", lockPath);
    edits.push({ start, end, replacement: `${quote}${input.nextVersion}${quote}` });
  }
  if (found.size !== members.size) throw divergent("Poetry lock omits path projects.", lockPath);

  let updatedLock = applyTextEdits(poetryLock, edits);
  const updatedData: unknown = getStaticTOMLValue(parseToml(updatedManifest, manifestPath));
  if (!record(updatedData)) throw unsupported("Invalid updated Poetry manifest.", manifestPath);
  const updatedHash = poetryHash(updatedData);
  if (updatedHash !== lock.metadata["content-hash"]) {
    const parsed = parseToml(updatedLock, lockPath);
    let hashRange: readonly [number, number] | undefined;
    traverseNodes(parsed, {
      enterNode(node) {
        if (
          node.type === "TOMLKeyValue" &&
          JSON.stringify(keyPath(node)) === '["metadata","content-hash"]' &&
          node.value.type === "TOMLValue" &&
          node.value.kind === "string"
        )
          hashRange = node.value.range;
      },
      leaveNode() {},
    });
    if (!hashRange) throw unsupported("Missing Poetry content hash token.", lockPath);
    updatedLock =
      updatedLock.slice(0, hashRange[0]) +
      JSON.stringify(updatedHash) +
      updatedLock.slice(hashRange[1]);
  }
  if (updatedLock !== poetryLock) files.push({ path: lockPath, content: updatedLock });

  return { present: true, capturedVersion: captured, files };
}

/** Plan the Python ecosystem: one project, a uv workspace or a Poetry path workspace. */
export function planPythonEcosystem(input: EcosystemInput): EcosystemPlan {
  const prefix = input.root;
  const repoPath = (relative: string) => (prefix === "" ? relative : `${prefix}/${relative}`);
  const get = (relative: string) => input.read(repoPath(relative));
  const context: PlanContext = { input, repoPath, get };

  const manifestSource = get("pyproject.toml");
  if (manifestSource === null)
    throw unsupported("A Python lockfile requires pyproject.toml.", repoPath("pyproject.toml"));
  const uvLock = get("uv.lock");
  const poetryLock = get("poetry.lock");
  const rootData: JsonObject = getStaticTOMLValue(
    parseToml(manifestSource, repoPath("pyproject.toml")),
  );
  const uvWorkspace =
    record(rootData.tool) && record(rootData.tool.uv) && record(rootData.tool.uv.workspace)
      ? rootData.tool.uv.workspace
      : null;

  if (uvWorkspace !== null && poetryLock !== null)
    throw unsupported(
      "Combining uv and Poetry workspaces is unsupported.",
      repoPath("poetry.lock"),
    );
  if (uvWorkspace !== null)
    return planUvWorkspace(context, manifestSource, rootData, uvWorkspace, uvLock);
  if (poetryLock !== null) return planPoetry(context, manifestSource, rootData, poetryLock);
  return planSingleProject(context, manifestSource, uvLock);
}
