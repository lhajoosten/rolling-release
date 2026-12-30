export type CargoPath = "Cargo.lock" | "Cargo.toml" | `${string}/Cargo.toml`;
export const maxCargoMembers = 25;

export function isCargoManifest(path: string): path is Exclude<CargoPath, "Cargo.lock"> {
  return /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*Cargo\.toml$/u.test(path) && path.length <= 512;
}

export const npmLockPaths = ["package-lock.json", "npm-shrinkwrap.json"] as const;
export type NpmLockPath = (typeof npmLockPaths)[number];

export interface VersionDirectories {
  node?: string;
  python?: string;
  cargo?: string;
}

function safeDirectoryPart(part: string) {
  return (
    part.trim() === part &&
    part !== "" &&
    part !== "." &&
    part !== ".." &&
    part.toLowerCase() !== ".git" &&
    !/[\\:*?[\]\p{Cc}]/u.test(part)
  );
}

export function parseVersionDirectories(value: unknown): VersionDirectories {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("versionDirectories must be an object.");
  const directories: VersionDirectories = {};
  for (const [key, path] of Object.entries(value)) {
    if (key !== "node" && key !== "python" && key !== "cargo")
      throw new Error("Unknown versionDirectories setting: " + key);
    if (typeof path !== "string" || !path.split("/").every(safeDirectoryPart))
      throw new Error(
        "Expected a safe repository-relative directory for versionDirectories." + key,
      );
    directories[key] = path;
  }
  return directories;
}
