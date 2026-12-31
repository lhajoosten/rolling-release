import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { ImageArchiveRecord, ImageBuildInput } from "../domain/image/publication.ts";
import type { ImagePublicationPort, ImageWriteResult } from "../ports/image.ts";

/** Hosted registry writes remain disabled until conditional immutability and verification are qualified. */
export function createUnsupportedImagePublicationPort(): ImagePublicationPort {
  return {
    capabilities: {
      build: false,
      upload: false,
      immutableTags: false,
      consistentReads: false,
      verify: false,
    },
    observeArchive: async () => ({
      state: "unknown",
      detail: "Hosted image publication is not qualified.",
    }),
    build: async () => ({
      status: "denied",
      detail: "Hosted image publication is not qualified.",
    }),
    observeManifest: async () => ({
      state: "unknown",
      detail: "Hosted image publication is not qualified.",
    }),
    uploadManifest: async () => ({
      status: "denied",
      detail: "Hosted image publication is not qualified.",
    }),
    verify: async () => ({
      ok: false,
      detail: "Hosted image publication is not qualified.",
    }),
  };
}

function archivePaths(input: ImageBuildInput): string[] {
  return [...new Set([input.dockerfile, ...input.buildInputs])].toSorted();
}

function archivePathParts(path: string): string[] | null {
  if (path.startsWith("/") || path.includes("\\")) return null;
  const parts = path.split("/");
  return parts.some((part) => part === "" || part === "." || part === ".." || part === ".git")
    ? null
    : parts;
}

async function safeDirectory(path: string) {
  const stat = await lstat(path);
  return stat.isDirectory() && !stat.isSymbolicLink();
}

async function readArchiveFile(root: string, path: string): Promise<Uint8Array | null> {
  const parts = archivePathParts(path);
  if (parts === null) return null;
  try {
    if (!(await safeDirectory(root))) return null;
    let current = root;
    for (const part of parts.slice(0, -1)) {
      current = join(current, part);
      if (!(await safeDirectory(current))) return null;
    }
    const leaf = parts.at(-1);
    if (leaf === undefined) return null;
    const file = join(current, leaf);
    const stat = await lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    return await readFile(file);
  } catch {
    return null;
  }
}

/** Build deterministic archive provenance from regular files; no image or registry claim is made. */
export async function buildDeterministicArchive(
  root: string,
  input: ImageBuildInput,
): Promise<ImageWriteResult<ImageArchiveRecord>> {
  const hash = createHash("sha256");
  for (const path of archivePaths(input)) {
    const bytes = await readArchiveFile(root, path);
    if (bytes === null)
      return { status: "denied", detail: "Archive input is not a safe readable regular file." };
    hash.update(path);
    hash.update("\u0000");
    hash.update(bytes);
    hash.update("\u0000");
  }
  const actual = hash.digest("hex");
  if (actual !== input.archiveSha256)
    return { status: "conflict", detail: "Archive checksum does not match the reviewed input." };
  return { status: "created", value: { ...input, state: "archive-built" } };
}
