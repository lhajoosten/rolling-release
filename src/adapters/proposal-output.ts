import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ProposalBlockerCode } from "../domain/proposal/model.ts";

const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const descriptor = (handle: FileHandle) => `/proc/self/fd/${handle.fd}`;

async function openChild(next: string): Promise<FileHandle> {
  try {
    await mkdir(next);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  return open(next, directory);
}

// Resolve one component at a time against the directory we actually opened.
// A renamed parent or late symlink can never redirect a write to its target.
async function openParent(path: string): Promise<FileHandle> {
  let parent = await open(sep, directory);
  try {
    for (const part of path.split(sep).filter(Boolean)) {
      const next = join(descriptor(parent), part);
      const child = await openChild(next);
      await parent.close();
      parent = child;
    }
    return parent;
  } catch (error) {
    await parent.close();
    throw error;
  }
}

interface Publication {
  readonly root: string;
  readonly source: string;
  readonly output: string;
  readonly signal?: AbortSignal | undefined;
  write(stage: string): Promise<void>;
}

function commit(
  input: Publication,
  stage: FileHandle,
  parent: FileHandle,
): ProposalBlockerCode | null {
  const executable = fileURLToPath(
    new URL("./publish-directory" + extname(import.meta.url), import.meta.url),
  );
  const result = spawnSync(
    process.execPath,
    [executable, dirname(input.output), basename(input.output), input.source],
    {
      cwd: input.root,
      stdio: ["ignore", "ignore", "pipe", stage.fd, parent.fd],
      env: {
        PATH: process.env.PATH,
        GIT_NO_LAZY_FETCH: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
      timeout: 30000,
    },
  );
  switch (result.status) {
    case 0:
      return null;
    case 2:
      return "OUTPUT_CONFLICT";
    case 3:
      return "PLAN_BLOCKED";
    case 4:
      return "INPUT_UNSAFE";
    default:
      return "PUBLICATION_UNAVAILABLE";
  }
}

export async function publishProposal(input: Publication): Promise<ProposalBlockerCode | null> {
  if (process.platform !== "linux") return "PUBLICATION_UNAVAILABLE";
  const parent = await openParent(dirname(input.output)).catch(() => null);
  if (!parent) return "INPUT_UNSAFE";
  try {
    const temp = await mkdtemp(join(descriptor(parent), ".rolling-release-"));
    const stage = await open(temp, directory);
    try {
      await input.write(join(descriptor(stage), "files"));
      if (input.signal?.aborted) return "GENERATION_CANCELLED";
      return commit(input, stage, parent);
    } finally {
      const pinned = await stage.stat();
      await stage.close();
      const entry = await lstat(temp).catch(() => null);
      if (entry?.dev === pinned.dev && entry.ino === pinned.ino)
        await rm(temp, { recursive: true, force: true });
    }
  } finally {
    await parent.close();
  }
}
