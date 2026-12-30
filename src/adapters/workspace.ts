import type { Dirent, Stats } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  ManifestFile,
  SourceEvidence,
  SourceWorkflowEvidence,
  WorkspacePort,
} from "../ports/doctor.ts";

const manifestNames = new Set<string>([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "bun.lock",
  "bun.lockb",
  "Cargo.toml",
  "Cargo.lock",
  "pyproject.toml",
  "uv.lock",
  "poetry.lock",
]);

const ignoredDirectories = new Set<string>([
  ".git",
  "node_modules",
  "target",
  ".venv",
  "dist",
  ".pnpm-store",
  "coverage",
  ".vitepress",
]);

function missing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

async function statOptional(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

function unsafeSegment(segment: string): boolean {
  return !segment || segment === "." || segment === ".." || /[\\/]/u.test(segment);
}

function hasExpectedKind(info: Stats, index: number, total: number): boolean {
  if (index < total - 1) return info.isDirectory();
  return info.isFile();
}

async function readWorkspaceFile(
  root: string,
  segments: readonly string[],
): Promise<string | null> {
  let current = resolve(root);
  for (const [index, segment] of segments.entries()) {
    if (unsafeSegment(segment)) throw new Error("Unsafe workspace path");
    current = join(current, segment);
    const info = await statOptional(current);
    if (info === null) return null;
    if (info.isSymbolicLink()) throw new Error(`Unsafe workspace symlink: ${segments.join("/")}`);
    if (!hasExpectedKind(info, index, segments.length)) return null;
  }
  return readFile(current, "utf8");
}

async function fileExists(root: string, segments: readonly string[]): Promise<boolean> {
  const value = await readWorkspaceFile(root, segments);
  return value !== null;
}

async function workflowEvidence(root: string): Promise<SourceWorkflowEvidence[]> {
  const directory = join(root, ".source", "workflows");
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
  const workflows: SourceWorkflowEvidence[] = [];
  for (const entry of entries.toSorted((left, right) => (left.name < right.name ? -1 : 1))) {
    if (!entry.isFile()) continue;
    const content = await readWorkspaceFile(root, [".source", "workflows", entry.name]);
    if (content !== null) workflows.push({ path: `.source/workflows/${entry.name}`, content });
  }
  return workflows;
}

async function optionalEntries(directory: string): Promise<Dirent[] | null> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

async function collectManifests(
  root: string,
  directory: string,
  prefix: string,
  manifests: ManifestFile[],
): Promise<void> {
  const entries = await optionalEntries(directory);
  if (entries === null) return;
  for (const entry of entries.toSorted((left, right) => (left.name < right.name ? -1 : 1))) {
    if (entry.isSymbolicLink()) continue;
    const relative = prefix + entry.name;
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name))
        await collectManifests(root, join(directory, entry.name), relative + "/", manifests);
      continue;
    }
    if (entry.isFile() && manifestNames.has(entry.name)) {
      const content = await readWorkspaceFile(root, relative.split("/"));
      if (content !== null) manifests.push({ path: relative, content });
    }
  }
}

export function createWorkspacePort(root: string): WorkspacePort {
  return {
    readConfig: () => readWorkspaceFile(root, [".rolling-release", "config.json"]),
    async readSourceEvidence(): Promise<SourceEvidence> {
      const [workflows, lock] = await Promise.all([
        workflowEvidence(root),
        readWorkspaceFile(root, [".source", "src.lock"]),
      ]);
      return { workflows, lock };
    },
    hasLegacyReview: () => fileExists(root, [".rolling-release", "review.json"]),
    async readManifests(): Promise<readonly ManifestFile[]> {
      const manifests: ManifestFile[] = [];
      await collectManifests(root, root, "", manifests);
      return manifests.toSorted((left, right) => (left.path < right.path ? -1 : 1));
    },
  };
}

export function createReleasePlanWorkspacePort(root: string) {
  return {
    readConfig: () => readWorkspaceFile(root, [".rolling-release", "config.json"]),
    readChangelog: () => readWorkspaceFile(root, ["CHANGELOG.md"]),
  };
}
