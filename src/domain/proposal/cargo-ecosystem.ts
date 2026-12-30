import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";

import { updateCargoVersions } from "../versions/cargo-version.ts";
import { VersionFilesError, record } from "../versions/version-adapters.ts";
import { isCargoManifest, maxCargoMembers } from "../versions/version-paths.ts";
import type { CargoPath } from "../versions/version-paths.ts";
import { VersionScopeError } from "./errors.ts";
import { assertSafeWorkspacePatterns, expandWorkspaceManifests } from "./workspace-patterns.ts";
import type { EcosystemInput, EcosystemPlan, VersionFileChange } from "./scope.ts";

type JsonObject = Record<string, unknown>;

function unsupported(detail: string, path?: string): VersionScopeError {
  return new VersionScopeError("layout-unsupported", detail, path);
}

function divergent(detail: string, path: string): VersionScopeError {
  return new VersionScopeError("version-divergent", detail, path);
}

function ambiguous(detail: string, path: string): VersionScopeError {
  return new VersionScopeError("version-ambiguous", detail, path);
}

/**
 * Classify rejections from the frozen Cargo transform. Its stale-lock and
 * external-collision messages are stable V1 contract text; anything else
 * describes an unsupported layout.
 */
function mapCargoError(error: unknown, repoPath: (relative: string) => string): VersionScopeError {
  if (error instanceof VersionScopeError) return error;
  if (error instanceof VersionFilesError) {
    const message = error.message;
    if (message.includes("must match the captured current version"))
      return divergent(message, repoPath("Cargo.toml"));
    if (message.includes("Cargo.lock needs") || message.includes("missing managed local packages"))
      return divergent(message, repoPath("Cargo.lock"));
    if (message.includes("already resolves an external"))
      return ambiguous(message, repoPath("Cargo.lock"));
    return unsupported(message, repoPath("Cargo.toml"));
  }
  throw error;
}

function cargoMembers(
  input: EcosystemInput,
  rootSource: string,
  root: string,
): CargoPath[] | undefined {
  let data: JsonObject;
  try {
    const parsed = getStaticTOMLValue(parseTOML(rootSource));
    if (!record(parsed)) throw new Error("not a table");
    data = parsed;
  } catch {
    throw unsupported(
      "Cargo.toml must be valid TOML.",
      root === "" ? "Cargo.toml" : `${root}/Cargo.toml`,
    );
  }
  const workspace = data.workspace;
  if (workspace === undefined) return undefined;
  if (!record(workspace)) throw unsupported("workspace must be a TOML table.", root);
  const { members = [], exclude = [] } = workspace;
  if (
    !Array.isArray(members) ||
    members.length > maxCargoMembers ||
    !Array.isArray(exclude) ||
    exclude.length !== 0
  )
    throw unsupported(
      "use a bounded explicit workspace.members list without exclusions",
      root === "" ? "Cargo.toml" : `${root}/Cargo.toml`,
    );

  const expanded = new Set<CargoPath>();
  for (const pattern of assertSafeWorkspacePatterns(members, "cargo workspace member patterns")) {
    if (pattern === ".") throw unsupported("workspace members must be member directories.", root);
    const matched = expandWorkspaceManifests(pattern, root, input.paths, "Cargo.toml");
    if (!matched.length)
      throw unsupported(
        `Cargo workspace member matches no manifest: ${pattern}.`,
        root === "" ? pattern : `${root}/${pattern}`,
      );
    for (const path of matched) {
      if (!isCargoManifest(path)) throw unsupported(`Unsafe Cargo workspace path: ${path}.`, path);
      expanded.add(path);
    }
  }
  if (expanded.size > maxCargoMembers) throw unsupported("Too many Cargo workspace members.", root);
  return [...expanded].toSorted();
}

/** Plan the Cargo ecosystem: one crate or a workspace with its lockfile. */
export function planCargoEcosystem(input: EcosystemInput): EcosystemPlan {
  const root = input.root;
  const repoPath = (relative: string) => (root === "" ? relative : `${root}/${relative}`);
  const get = (relative: string) => input.read(repoPath(relative));

  const rootSource = get("Cargo.toml");
  if (rootSource === null)
    throw unsupported("A Cargo lockfile requires Cargo.toml.", repoPath("Cargo.toml"));

  const members = cargoMembers(input, rootSource, root);
  const entries: [CargoPath, string | null][] = [
    ["Cargo.toml", rootSource],
    ["Cargo.lock", get("Cargo.lock")],
  ];
  for (const member of members ?? []) {
    const source = get(member);
    if (source === null)
      throw unsupported(`provide the tracked member manifest ${member}.`, repoPath(member));
    entries.push([member, source]);
  }

  let result;
  try {
    result = updateCargoVersions(
      Object.fromEntries(entries),
      { currentVersion: input.currentVersion, nextVersion: input.nextVersion },
      members,
    );
  } catch (error) {
    throw mapCargoError(error, repoPath);
  }
  if (result === null)
    throw unsupported("Cargo.toml is required for a Cargo release scope.", repoPath("Cargo.toml"));

  const files: VersionFileChange[] = result.files
    .filter((file) => file.before !== file.after)
    .map((file) => ({ path: repoPath(file.path), content: file.after }));
  return { present: true, capturedVersion: result.version, files };
}
