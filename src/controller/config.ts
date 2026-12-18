import { parseTargetMajor } from "../release/core.ts";
import { parseVersionDirectories, type VersionDirectories } from "../release/version-paths.ts";
import { blob } from "./local.ts";
import { object, sha } from "./remote.ts";

interface ReleaseConfig {
  autoCorrectPrTitle: boolean;
  targetMajor?: number;
  versionDirectories?: VersionDirectories;
  startSha?: string;
  publishImage?: boolean;
}

const path = ".rolling-release/config.json";

export async function readReleaseConfig(root: string, source: string): Promise<ReleaseConfig> {
  const contents = await blob(root, source, path);
  return parseReleaseConfig(contents);
}

const settings = new Set<string>([
  "autoCorrectPrTitle",
  "targetMajor",
  "startSha",
  "publishImage",
  "versionDirectories",
]);

function releaseSettings(contents: string | null) {
  const config = contents === null ? {} : object(JSON.parse(contents));
  for (const key of Object.keys(config))
    if (!settings.has(key)) throw new Error(`Unknown setting in ${path}: ${key}`);
  return config;
}

export function parseReleaseConfig(contents: string | null): ReleaseConfig {
  const {
    targetMajor,
    startSha,
    publishImage,
    versionDirectories,
    autoCorrectPrTitle = true,
  } = releaseSettings(contents);
  if (typeof autoCorrectPrTitle !== "boolean")
    throw new Error(`autoCorrectPrTitle in ${path} must be a boolean`);
  if (publishImage !== undefined && typeof publishImage !== "boolean")
    throw new Error(`publishImage in ${path} must be a boolean`);
  return {
    autoCorrectPrTitle,
    ...(targetMajor === undefined ? {} : { targetMajor: parseTargetMajor(targetMajor) }),
    ...(versionDirectories === undefined
      ? {}
      : { versionDirectories: parseVersionDirectories(versionDirectories) }),
    ...(startSha === undefined ? {} : { startSha: sha(startSha) }),
    ...(publishImage === undefined ? {} : { publishImage }),
  };
}
