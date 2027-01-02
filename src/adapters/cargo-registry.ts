import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

const registry = "index.crates.io-1949cf8c6b5b557f";
const index = "index/" + registry;
const archives = "cache/" + registry;

function requireSafe(condition: boolean): asserts condition {
  if (!condition) throw new Error("Invalid offline Cargo registry seed");
}

async function entries(root: string, prefix: string, depth: number): Promise<string[]> {
  const directory = join(root, prefix);
  requireSafe((await realpath(directory)) === directory);
  const paths: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix + "/" + entry.name;
    requireSafe(/^[a-zA-Z0-9_+-][a-zA-Z0-9_.+-]*$/u.test(entry.name));
    if (entry.isDirectory() && depth > 0) {
      paths.push(...(await entries(root, path, depth - 1)));
    } else {
      requireSafe(entry.isFile() && (prefix !== archives || entry.name.endsWith(".crate")));
      paths.push(path);
    }
  }
  return paths;
}

// Only copy sparse metadata and archives. Cargo verifies and unpacks the latter
// itself. Neither the original Cargo home nor an extracted src tree is trusted.
export async function seedCargoRegistry(
  env: NodeJS.ProcessEnv,
  home: string,
  files: readonly string[],
): Promise<void> {
  const source = env.ROLLING_RELEASE_CARGO_REGISTRY;
  const digest = env.ROLLING_RELEASE_CARGO_SHA256;
  if (source === undefined && digest === undefined) return;
  requireSafe(source !== undefined && isAbsolute(source) && /^[a-f0-9]{64}$/u.test(digest ?? ""));
  requireSafe(!files.some((path) => /(?:^|\/)\.cargo\/config(?:\.toml)?$/iu.test(path)));
  const root = resolve(source);
  const target = join(home, "cargo", "registry");
  const paths = [
    ...(await entries(root, archives, 0)),
    ...(await entries(root, index + "/.cache", 2)),
  ];
  const hash = createHash("sha256");
  for (const path of paths.toSorted()) {
    const file = join(root, path);
    requireSafe((await lstat(file)).isFile());
    const bytes = await readFile(file);
    hash.update(createHash("sha256").update(bytes).digest("hex") + "  " + path + "\n");
    await mkdir(dirname(join(target, path)), { recursive: true });
    await writeFile(join(target, path), bytes, { flag: "wx" });
  }
  requireSafe(hash.digest("hex") === digest);
  await writeFile(
    join(target, index, "config.json"),
    JSON.stringify({
      dl: "https://static.crates.io/crates",
      api: "https://crates.io",
    }),
    { flag: "wx" },
  );
}
