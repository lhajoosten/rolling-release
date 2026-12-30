import { parseUniqueJson } from "./unique-json.ts";
import { isFullGitObjectId } from "../git/object-id.ts";
import { parseTargetMajor } from "../release/core.ts";
import { parseVersionDirectories, type VersionDirectories } from "../versions/version-paths.ts";

export interface ReleaseConfig {
  autoCorrectPrTitle: boolean;
  targetMajor?: number;
  versionDirectories?: VersionDirectories;
  startSha?: string;
  publishImage?: boolean;
}

export const releaseConfigPath = ".rolling-release/config.json";

const path = releaseConfigPath;

const settings = new Set<string>([
  "autoCorrectPrTitle",
  "targetMajor",
  "startSha",
  "publishImage",
  "versionDirectories",
]);

function releaseSettings(contents: string | null): Record<string, unknown> {
  if (contents === null) return {};
  let parsed: unknown;
  try {
    parsed = parseUniqueJson(contents);
  } catch {
    throw new Error(`Invalid JSON in ${path}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(`Expected an object in ${path}`);
  const config = Object.fromEntries(Object.entries(parsed));
  for (const key of Object.keys(config))
    if (!settings.has(key)) throw new Error(`Unknown setting in ${path}: ${key}`);
  return config;
}

function startSha(value: unknown): string {
  if (!isFullGitObjectId(value)) throw new Error("Invalid Git object ID");
  return value;
}

export function parseReleaseConfig(contents: string | null): ReleaseConfig {
  const {
    targetMajor,
    startSha: rawStartSha,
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
    ...(rawStartSha === undefined ? {} : { startSha: startSha(rawStartSha) }),
    ...(publishImage === undefined ? {} : { publishImage }),
  };
}
