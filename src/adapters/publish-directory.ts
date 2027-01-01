// Run in a separate Node process with just two pinned directory descriptors.
// Node's fs.rename can overwrite an existing empty directory. There is deliberately
// no check-then-rename fallback if the host lacks atomic no-replace semantics.
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { basename } from "node:path";

function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["--no-pager", "--no-optional-locks", "--no-replace-objects", ...args],
    { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function safeName(name: string | undefined): name is string {
  return (
    name !== undefined &&
    name.length > 0 &&
    basename(name) === name &&
    name !== "." &&
    name !== ".."
  );
}

function sourceMatches(source: string): boolean {
  try {
    return (
      git("symbolic-ref", "--quiet", "HEAD") === "refs/heads/main" &&
      git("rev-parse", "--verify", "HEAD^{commit}") === source
    );
  } catch {
    // A detached or deleted HEAD cannot prove the reviewed plan is current.
    return false;
  }
}

function publish(): number {
  const [, , parent, name, source] = process.argv;
  if (!parent || !safeName(name) || !source) return 4;
  // node:ffi is an optional prefix-only builtin. A runtime without FFI must
  // report publication unavailable, never substitute a replacing rename.
  const ffi = process.getBuiltinModule("node:ffi");
  if (!ffi) return 5;
  const { lib, functions } = ffi.dlopen("libc.so.6", {
    renameat2: { return: "i32", arguments: ["i32", "string", "i32", "string", "u32"] },
  });
  try {
    if (!sourceMatches(source)) return 3;
    if (realpathSync("/proc/self/fd/4") !== parent || realpathSync(parent) !== parent) return 4;
    const renameNoReplace = 1;
    if (functions.renameat2(3, "files", 4, name, renameNoReplace) === 0) return 0;
    return existsSync(`/proc/self/fd/4/${name}`) ? 2 : 5;
  } finally {
    lib.close();
  }
}

if (import.meta.main) process.exitCode = publish();
