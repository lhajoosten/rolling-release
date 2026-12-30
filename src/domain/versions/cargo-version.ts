import { getStaticTOMLValue, parseTOML, traverseNodes } from "toml-eslint-parser";
import { VersionFilesError, expectedVersion, keyPath, record } from "./version-adapters.ts";
import type { VersionPlan } from "./version-adapters.ts";
import type { AST as TomlAST } from "toml-eslint-parser";

import { isCargoManifest, maxCargoMembers } from "./version-paths.ts";
import type { CargoPath } from "./version-paths.ts";

export type CargoContents = Readonly<Partial<Record<CargoPath, string | null>>>;

function posixDirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "." : path.slice(0, index);
}

function posixRemainder(parts: string[], segment: string): void {
  if (segment === "" || segment === ".") return;
  if (segment === "..") {
    if (parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else parts.push(segment);
    return;
  }
  parts.push(segment);
}

function posixNormalize(path: string): string {
  const parts: string[] = [];
  for (const segment of path.split("/")) posixRemainder(parts, segment);
  return parts.join("/") || ".";
}

function manifest(source: string, path: CargoPath) {
  try {
    const ast = parseTOML(source);
    return { ast, data: getStaticTOMLValue(ast) };
  } catch {
    throw new VersionFilesError(`${path} must be valid TOML.`);
  }
}

function unsupported(detail: string): never {
  throw new VersionFilesError(`Unsupported Cargo release layout: ${detail}.`);
}

export function cargoMemberPaths(source: string): readonly CargoPath[] {
  const { workspace } = manifest(source, "Cargo.toml").data;
  if (workspace === undefined) return [];
  if (!record(workspace)) unsupported("workspace must be a TOML table");
  const { members = [], exclude = [] } = workspace;
  if (
    !Array.isArray(members) ||
    members.length > maxCargoMembers ||
    !Array.isArray(exclude) ||
    exclude.length !== 0
  )
    unsupported("use a bounded explicit workspace.members list without exclusions");
  const paths = members.map((member: unknown) => {
    if (typeof member !== "string") unsupported("workspace members must be directory names");
    const path = `${member}/Cargo.toml`;
    if (!isCargoManifest(path))
      unsupported("list explicit repository-relative workspace member directories without globs");
    return path;
  });
  if (new Set(paths).size !== paths.length)
    unsupported("workspace member directories must be unique");
  return paths.toSorted();
}

export async function readCargoContents(
  get: (path: CargoPath) => Promise<string | null>,
  members?: readonly CargoPath[],
): Promise<CargoContents> {
  const root = await get("Cargo.toml");
  if (root === null) return {};
  const entries: [CargoPath, string | null][] = [
    ["Cargo.toml", root],
    ["Cargo.lock", await get("Cargo.lock")],
  ];
  for (const path of members ?? cargoMemberPaths(root)) entries.push([path, await get(path)]);
  return Object.fromEntries(entries);
}

type AST = ReturnType<typeof parseTOML>;
type Replacement = { start: number; end: number; value: string };

function tomlQuote(raw: string): string | undefined {
  return raw.startsWith('"""') || raw.startsWith("'''") ? raw.slice(0, 3) : raw[0];
}

function collectReplacements(
  node: TomlAST.TOMLKeyValue,
  source: string,
  replacement: (path: readonly (string | number)[], value: string) => string | undefined,
  changes: Replacement[],
) {
  const path = keyPath(node);
  const values = node.value.type === "TOMLArray" ? node.value.elements : [node.value];
  for (const [index, token] of values.entries()) {
    if (token.type !== "TOMLValue" || token.kind !== "string") continue;
    const tokenPath = node.value.type === "TOMLArray" ? [...path, index] : path;
    const value = replacement(tokenPath, token.value);
    if (value === undefined || value === token.value) continue;
    const [start, end] = token.range;
    const raw = source.slice(start, end);
    const quote = tomlQuote(raw);
    changes.push({ start, end, value: `${quote}${value}${quote}` });
  }
}

function rewrite(
  source: string,
  ast: AST,
  replacement: (path: readonly (string | number)[], value: string) => string | undefined,
): string {
  const changes: Replacement[] = [];
  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== "TOMLKeyValue") return;
      collectReplacements(node, source, replacement, changes);
    },
    leaveNode() {},
  });
  let result = source;
  for (const { start, end, value } of changes.toSorted((a, b) => b.start - a.start))
    result = result.slice(0, start) + value + result.slice(end);
  return result;
}

const dependencyKinds = [
  "dependencies",
  "dev-dependencies",
  "build-dependencies",
  "dev_dependencies",
  "build_dependencies",
];

function dependencyTables(data: Record<string, unknown>) {
  const sections = [{ prefix: [] as string[], table: data }];
  if (record(data.workspace)) sections.push({ prefix: ["workspace"], table: data.workspace });
  if (record(data.target))
    for (const [target, table] of Object.entries(data.target))
      if (record(table)) sections.push({ prefix: ["target", target], table });
  return sections;
}

type Manifest = { path: CargoPath; source: string; ast: AST; data: Record<string, unknown> };

function managedPackageName(
  path: CargoPath,
  data: Record<string, unknown>,
  workspace: Record<string, unknown> | null,
): string {
  const pkg = data.package;
  if (!record(pkg) || typeof pkg.name !== "string" || !/^[A-Za-z0-9_-]+$/u.test(pkg.name))
    unsupported(`${path} requires a static package.name`);
  if (
    pkg.workspace !== undefined ||
    (path !== "Cargo.toml" && data.workspace !== undefined) ||
    (workspace && (!record(pkg.version) || pkg.version.workspace !== true))
  )
    unsupported(
      `${path} must inherit the shared workspace version without a separate workspace root`,
    );
  return pkg.name;
}

function managedPackages(
  manifests: readonly Manifest[],
  workspace: Record<string, unknown> | null,
) {
  const packages = new Map<string, string>();
  for (const { path, data } of manifests) {
    if (path === "Cargo.toml" && workspace && data.package === undefined) continue;
    const name = managedPackageName(path, data, workspace);
    if ([...packages.values()].includes(name))
      unsupported(`workspace package name ${name} is ambiguous`);
    packages.set(posixDirname(path), name);
  }
  if (packages.size === 0) unsupported("the workspace must contain at least one package");

  return packages;
}

function updatedRequirement(
  dep: Record<string, unknown>,
  path: CargoPath,
  alias: string,
  version: string,
): RegExpExecArray {
  const requirement =
    typeof dep.version === "string"
      ? /^([ \t]*[=~^]?[ \t]*)(\d+\.\d+\.\d+)([ \t]*)$/u.exec(dep.version)
      : null;
  if (!requirement || requirement[2] !== version)
    unsupported(
      `${path} dependency ${alias} needs a simple version requirement matching ${version}`,
    );
  return requirement;
}

type CargoDependencyUpdate = {
  packages: Map<string, string>;
  version: string;
  next: string;
  updates: Map<string, string>;
};

function updateDependency(
  path: CargoPath,
  alias: string,
  dep: unknown,
  { packages, version, next, updates }: CargoDependencyUpdate,
  { prefix, kind }: { prefix: string[]; kind: string },
) {
  if (!record(dep) || dep.path === undefined) return;
  if (
    typeof dep.path !== "string" ||
    !/^(?:(?:\.\.?\/)*)((?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\/?|\.)$/u.test(
      dep.path,
    )
  )
    unsupported(`${path} dependency ${alias} needs a relative path to a managed workspace package`);
  const name = packages.get(
    posixNormalize(posixDirname(path) + "/" + dep.path).replace(/\/$/u, ""),
  );
  if (name !== (dep.package ?? alias))
    unsupported(
      `${path} dependency ${alias} must point to an explicitly managed package with a matching name`,
    );
  if (dep.version === undefined) return;
  const requirement = updatedRequirement(dep, path, alias, version);
  updates.set(
    JSON.stringify([...prefix, kind, alias, "version"]),
    `${requirement[1]}${next}${requirement[3]}`,
  );
}

function updateDependencies(
  path: CargoPath,
  data: Record<string, unknown>,
  update: CargoDependencyUpdate,
) {
  for (const { prefix, table } of dependencyTables(data)) {
    for (const kind of dependencyKinds) {
      const dependencies = table[kind];
      if (!record(dependencies)) continue;
      for (const [alias, dep] of Object.entries(dependencies)) {
        updateDependency(path, alias, dep, update, { prefix, kind });
      }
    }
  }
}

function isManagedLockEntry(
  pkg: unknown,
  names: Set<string>,
  found: Set<string>,
  version: string,
  next: string,
): pkg is Record<string, unknown> & { name: string; version: string } {
  if (!record(pkg) || typeof pkg.name !== "string" || typeof pkg.version !== "string")
    unsupported("Cargo.lock has an invalid package entry");
  if (!names.has(pkg.name)) return false;
  if (pkg.source !== undefined) {
    if (next !== version && pkg.version === next)
      unsupported(
        `Cargo.lock already resolves an external ${pkg.name} at the proposed version ${next}`,
      );
    return false;
  }
  if (pkg.version !== version || found.has(pkg.name))
    unsupported(`Cargo.lock needs one local ${pkg.name} entry at ${version}`);
  return true;
}

function cargoLockIndices(
  data: Record<string, unknown>,
  names: Set<string>,
  version: string,
  next: string,
): Set<number> {
  const indices = new Set<number>();
  const found = new Set<string>();
  if (!Array.isArray(data.package))
    unsupported("Cargo.lock must use lockfile format 3 or 4 with package entries");
  const entries: unknown[] = data.package;
  for (const [index, pkg] of entries.entries()) {
    if (!isManagedLockEntry(pkg, names, found, version, next)) continue;
    indices.add(index);
    found.add(pkg.name);
  }
  if (found.size !== names.size)
    unsupported("Cargo.lock is missing managed local packages; refresh it before releasing");
  return indices;
}

function updatedLockDependency(
  key: string | number | undefined,
  element: string | number | undefined,
  value: string,
  names: Set<string>,
  { version, next }: { version: string; next: string },
): string | undefined {
  if (key === "dependencies" && typeof element === "number") {
    const [name, from, source] = value.split(" ");
    if (name && names.has(name) && from === version && source === undefined)
      return `${name} ${next}`;
  }
  return undefined;
}

function appendCargoLock(
  contents: CargoContents,
  packages: Map<string, string>,
  version: string,
  next: string,
  files: { path: CargoPath; before: string; after: string }[],
) {
  const lock = contents["Cargo.lock"];
  if (lock != null) {
    const { ast, data } = manifest(lock, "Cargo.lock");
    const names = new Set(packages.values());
    if ((data.version !== 3 && data.version !== 4) || !Array.isArray(data.package))
      unsupported("Cargo.lock must use lockfile format 3 or 4 with package entries");
    const indices = cargoLockIndices(data, names, version, next);
    const after = rewrite(lock, ast, ([table, index, key, element], value) => {
      if (table !== "package" || typeof index !== "number") return undefined;
      if (key === "version" && indices.has(index)) return next;
      return updatedLockDependency(key, element, value, names, { version, next });
    });
    files.push({ path: "Cargo.lock", before: lock, after });
  }
}

export function updateCargoVersions(
  contents: CargoContents,
  plan: VersionPlan,
  members?: readonly CargoPath[],
) {
  const root = contents["Cargo.toml"];
  if (root == null) return null;
  const paths = ["Cargo.toml", ...(members ?? cargoMemberPaths(root))] as const;
  const manifests = paths.map((path) => {
    const source = contents[path];
    if (source == null) return unsupported(`provide the tracked member manifest ${path}`);
    return { path, source, ...manifest(source, path) };
  });
  const rootData = manifests[0]?.data ?? {};
  const workspace = record(rootData.workspace) ? rootData.workspace : null;
  const versionKey = workspace ? ["workspace", "package", "version"] : ["package", "version"];
  const versionTable = workspace ? workspace.package : rootData.package;
  const version = record(versionTable) ? versionTable.version : undefined;
  expectedVersion(version, plan, `Cargo.toml ${versionKey.join(".")}`);
  const packages = managedPackages(manifests, workspace);

  const next = plan.nextVersion ?? version;
  const files = manifests.flatMap(({ path, source, ast, data }) => {
    if (data.patch !== undefined || data.replace !== undefined)
      unsupported(`${path} uses Cargo patch or replace overrides`);
    const updates = new Map<string, string>();
    if (path === "Cargo.toml") updates.set(JSON.stringify(versionKey), next);
    updateDependencies(path, data, { packages, version, next, updates });
    const after = rewrite(source, ast, (key) => updates.get(JSON.stringify(key)));
    return path === "Cargo.toml" || after !== source ? [{ path, before: source, after }] : [];
  });

  appendCargoLock(contents, packages, version, next, files);
  return { version, files };
}
