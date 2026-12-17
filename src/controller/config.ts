import { parseTargetMajor } from "../release/core.ts";
import { parseVersionDirectories, type VersionDirectories } from "../release/version-paths.ts";
import { blob } from "./local.ts";
import { object, sha } from "./remote.ts";

interface ReleaseConfig {
  targetMajor?: number;
  versionDirectories?: VersionDirectories;
  startSha?: string;
  publishImage?: boolean;
}

export async function readReleaseConfig(root: string, source: string): Promise<ReleaseConfig> {
  const path = ".rolling-release/config.json";
  const contents = await blob(root, source, path);
  if (contents === null) return {};
  const config = object(JSON.parse(contents));
  for (const key of Object.keys(config))
    if (!["targetMajor", "startSha", "publishImage", "versionDirectories"].includes(key))
      throw new Error(`Unknown setting in ${path}: ${key}`);
  const { targetMajor, startSha, publishImage, versionDirectories } = config;
  if (publishImage !== undefined && typeof publishImage !== "boolean")
    throw new Error(`publishImage in ${path} must be a boolean`);
  return {
    ...(targetMajor === undefined ? {} : { targetMajor: parseTargetMajor(targetMajor) }),
    ...(versionDirectories === undefined
      ? {}
      : { versionDirectories: parseVersionDirectories(versionDirectories) }),
    ...(startSha === undefined ? {} : { startSha: sha(startSha) }),
    ...(publishImage === undefined ? {} : { publishImage }),
  };
}
