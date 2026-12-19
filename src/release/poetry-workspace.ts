import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getStaticTOMLValue, parseTOML, traverseNodes } from "toml-eslint-parser";
import { updateProjectRequirements } from "./python-requirements.ts";
import {
  applyTextEdits,
  keyPath,
  lockPackageVersion,
  lockPackages,
  record,
  updatePyprojectVersion,
} from "./version-adapters.ts";

const normalized = (name: string) => name.toLowerCase().replace(/[-_.]+/gu, "-");
function containsPathDependency(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsPathDependency);
  return (
    record(value) &&
    (typeof value.path === "string" || Object.values(value).some(containsPathDependency))
  );
}
function pythonJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number")
    return JSON.stringify(value);
  if (typeof value === "string") {
    for (let index = 0; index < value.length; index++)
      if (value.charCodeAt(index) > 127)
        throw new Error("Non-ASCII Poetry lock metadata is unsupported.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(pythonJson).join(", ")}]`;
  if (!record(value)) throw new Error("Unsupported Poetry metadata in lock hash.");
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${pythonJson(key)}: ${pythonJson(value[key])}`)
    .join(", ")}}`;
}
function poetryHashPart(poetry: Record<string, unknown>, projectPart: Record<string, unknown>) {
  const poetryPart: Record<string, unknown> = {};
  for (const key of ["dependencies", "source", "extras", "dev-dependencies", "group"]) {
    if (poetry[key] !== undefined) poetryPart[key] = poetry[key];
    else if (key !== "group" && !Object.keys(projectPart).length) poetryPart[key] = null;
  }
  return poetryPart;
}

function hash(data: Record<string, unknown>): string {
  const project = record(data.project) ? data.project : {};
  const poetry = record(data.tool) && record(data.tool.poetry) ? data.tool.poetry : {};
  const projectPart: Record<string, unknown> = {};
  for (const key of ["requires-python", "dependencies", "optional-dependencies"])
    if (project[key] !== undefined) projectPart[key] = project[key];
  const poetryPart = poetryHashPart(poetry, projectPart);
  const value = Object.keys(projectPart).length
    ? { project: projectPart, tool: { poetry: poetryPart } }
    : poetryPart;
  return createHash("sha256").update(pythonJson(value)).digest("hex");
}

function poetryPathDependencies(data: Record<string, unknown>) {
  const poetry = record(data.tool) && record(data.tool.poetry) ? data.tool.poetry : {};
  const dependencies = record(poetry.dependencies) ? poetry.dependencies : {};
  if (containsPathDependency(poetry.group) || containsPathDependency(poetry["dev-dependencies"]))
    throw new Error("Poetry path dependencies in dependency groups are unsupported.");
  if (
    Object.values(dependencies).some(
      (value) => Array.isArray(value) && containsPathDependency(value),
    )
  )
    throw new Error("Conditional Poetry path dependencies are unsupported.");
  const local = Object.entries(dependencies).filter(
    ([, value]) => record(value) && typeof value.path === "string",
  );
  return local;
}

async function poetryMemberPath(root: string, dependency: unknown) {
  if (!record(dependency) || typeof dependency.path !== "string")
    throw new Error("Invalid Poetry path dependency.");
  const path = dependency.path.replace(/^\.\//u, "");
  if (
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Unsafe Poetry path dependency.");
  let location = root;
  for (const part of [...path.split("/"), "pyproject.toml"]) {
    location = join(location, part);
    if ((await lstat(location)).isSymbolicLink())
      throw new Error("Poetry path dependency traverses a symlink.");
  }
  return { path, location };
}

function rejectNestedPoetryPaths(memberPoetry: Record<string, unknown>) {
  if (
    record(memberPoetry.dependencies) &&
    Object.values(memberPoetry.dependencies).some(
      (value) => record(value) && typeof value.path === "string",
    )
  )
    throw new Error("Nested Poetry path dependencies are unsupported.");
}

function validatePoetryMember(
  text: string,
  name: string,
  members: Map<string, { path: string; version: string }>,
) {
  const memberData: unknown = getStaticTOMLValue(parseTOML(text));
  if (!record(memberData)) throw new Error("Invalid Poetry path package.");
  const memberPoetry =
    record(memberData.tool) && record(memberData.tool.poetry) ? memberData.tool.poetry : {};
  const memberName =
    record(memberData.project) && typeof memberData.project.name === "string"
      ? memberData.project.name
      : memberPoetry.name;
  if (
    typeof memberName !== "string" ||
    normalized(memberName) !== normalized(name) ||
    members.has(normalized(name))
  )
    throw new Error("Poetry path package name mismatch or duplicate.");
  rejectNestedPoetryPaths(memberPoetry);
}

async function poetryMembers(
  root: string,
  local: [string, unknown][],
  previousVersion: string | null,
  nextVersion: string,
  files: Map<string, string>,
) {
  const members = new Map<string, { path: string; version: string }>();
  for (const [name, dependency] of local) {
    const { path, location } = await poetryMemberPath(root, dependency);
    const text = await readFile(location, "utf8");
    validatePoetryMember(text, name, members);
    const update = updatePyprojectVersion(text, { currentVersion: previousVersion, nextVersion });
    members.set(normalized(name), { path, version: update.version });
    if (update.content !== text) files.set(`${path}/pyproject.toml`, update.content);
  }
  return members;
}

function matchingPoetrySource(
  source: unknown,
  member: { path: string; version: string } | undefined,
): boolean {
  if (!member || !record(source) || source.type !== "directory") {
    if (!member && record(source) && source.type === "directory")
      throw new Error("Unrecognized Poetry directory package.");
    return false;
  }
  return true;
}

function validatePoetryLockEntry(
  entry: unknown,
  members: Map<string, { path: string; version: string }>,
  found: Set<string>,
) {
  if (!record(entry) || typeof entry.name !== "string")
    throw new Error("Malformed Poetry lock package.");
  const name = normalized(entry.name),
    member = members.get(name);
  if (!matchingPoetrySource(entry.source, member) || !member || !record(entry.source))
    return undefined;
  if (found.has(name) || entry.source.url !== member.path || entry.version !== member.version)
    throw new Error(`Poetry lock does not match ${name}.`);
  found.add(name);
  return name;
}

function poetryLockEdits(
  lock: Record<string, unknown>,
  ast: ReturnType<typeof parseTOML>,
  lockText: string,
  members: Map<string, { path: string; version: string }>,
  nextVersion: string,
) {
  const packages = lockPackages(lock, "Poetry 2.1 lock is stale or unsupported.");
  const found = new Set<string>();
  const edits = packages.flatMap((entry, index) => {
    if (!validatePoetryLockEntry(entry, members, found)) return [];
    const value = lockPackageVersion(
      ast,
      index,
      "Malformed Poetry lock table.",
      "Poetry lock package lacks version.",
    );
    const [start, end] = value.range,
      quote = lockText[start];
    if (quote !== "'" && quote !== '"') throw new Error("Unsupported Poetry version quote.");
    return [{ start, end, replacement: `${quote}${nextVersion}${quote}` }];
  });
  if (found.size !== members.size) throw new Error("Poetry lock omits path projects.");
  return edits;
}

function updatePoetryContentHash(
  updated: string,
  updatedManifest: string,
  previousHash: unknown,
): string {
  const newData: unknown = getStaticTOMLValue(parseTOML(updatedManifest));
  if (!record(newData)) throw new Error("Invalid updated Poetry manifest.");
  const updatedHash = hash(newData);
  if (updatedHash !== previousHash) {
    const parsed = parseTOML(updated);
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
    if (!hashRange) throw new Error("Missing Poetry content hash token.");
    updated =
      updated.slice(0, hashRange[0]) + JSON.stringify(updatedHash) + updated.slice(hashRange[1]);
  }
  return updated;
}

async function updatePoetryWorkspaceLock(
  lockPath: string,
  data: Record<string, unknown>,
  updatedManifest: string,
  members: Map<string, { path: string; version: string }>,
  { nextVersion, files }: { nextVersion: string; files: Map<string, string> },
) {
  const lockText = await readFile(lockPath, "utf8"),
    ast = parseTOML(lockText);
  const lock: unknown = getStaticTOMLValue(ast);
  if (
    !record(lock) ||
    !record(lock.metadata) ||
    lock.metadata["lock-version"] !== "2.1" ||
    lock.metadata["content-hash"] !== hash(data) ||
    !Array.isArray(lock.package)
  )
    throw new Error("Poetry 2.1 lock is stale or unsupported.");
  const edits = poetryLockEdits(lock, ast, lockText, members, nextVersion);
  let updated = applyTextEdits(lockText, edits);
  updated = updatePoetryContentHash(updated, updatedManifest, lock.metadata["content-hash"]);
  if (updated !== lockText) files.set("poetry.lock", updated);
}

/** Supports static Poetry 2.1 lockfiles with direct, in-repository path projects. */
export async function planPoetryWorkspace(
  root: string,
  previousVersion: string | null,
  nextVersion: string,
): Promise<ReadonlyMap<string, string> | null> {
  const manifest = await readFile(join(root, "pyproject.toml"), "utf8");
  const data: unknown = getStaticTOMLValue(parseTOML(manifest));
  if (!record(data)) throw new Error("Invalid Python manifest.");
  const lockPath = join(root, "poetry.lock");
  try {
    if ((await lstat(lockPath)).isSymbolicLink())
      throw new Error("poetry.lock must not be a symlink.");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  const local = poetryPathDependencies(data);
  const rootUpdate = updatePyprojectVersion(manifest, {
    currentVersion: previousVersion,
    nextVersion,
  });
  const files = new Map<string, string>();
  const updatedManifest = updateProjectRequirements(
    rootUpdate.content,
    new Set(local.map(([name]) => normalized(name))),
    rootUpdate.version,
    nextVersion,
  );
  if (updatedManifest !== manifest) files.set("pyproject.toml", updatedManifest);
  const members = await poetryMembers(root, local, previousVersion, nextVersion, files);
  await updatePoetryWorkspaceLock(lockPath, data, updatedManifest, members, { nextVersion, files });
  return files;
}
