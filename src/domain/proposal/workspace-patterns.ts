import { VersionScopeError } from "./errors.ts";

const unsafeGlobSegment = /[?[\]{}]/u;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Validate explicit workspace member patterns. Only literal segments and single
 * `*` segments are supported; traversal, negation, absolute paths, `**`, `?`,
 * character classes and braces are rejected instead of guessed.
 */
export function assertSafeWorkspacePatterns(patterns: unknown, label: string): readonly string[] {
  if (!Array.isArray(patterns))
    throw new VersionScopeError("layout-unsupported", `${label} must list member patterns.`);
  for (const pattern of patterns) {
    if (typeof pattern !== "string")
      throw new VersionScopeError(
        "layout-unsupported",
        `${label} member patterns must be strings.`,
      );
    if (
      pattern.startsWith("!") ||
      pattern.startsWith("/") ||
      pattern.endsWith("/") ||
      pattern.includes("\\")
    )
      throw new VersionScopeError(
        "layout-unsupported",
        `Unsupported workspace member pattern: ${pattern}.`,
      );
    if (pattern === ".") continue;
    for (const segment of pattern.split("/")) {
      if (segment === "" || segment === "." || segment === "..")
        throw new VersionScopeError(
          "layout-unsupported",
          `Unsupported workspace member pattern: ${pattern}.`,
        );
      if (segment !== "*" && (unsafeGlobSegment.test(segment) || segment.includes("*")))
        throw new VersionScopeError(
          "layout-unsupported",
          `Unsupported workspace member pattern: ${pattern}.`,
        );
    }
  }
  return [...patterns];
}

/**
 * Expand one safe pattern against repository-relative tree paths and return the
 * manifests it matches, excluding node_modules. The pattern is anchored to the
 * ecosystem root, so it can never escape that root.
 */
export function expandWorkspaceManifests(
  pattern: string,
  root: string,
  paths: readonly string[],
  manifest: string,
): readonly string[] {
  const full = root === "" ? pattern : `${root}/${pattern}`;
  const source = full
    .split("/")
    .map((segment) => (segment === "*" ? "[^/]+" : escapeRegExp(segment)))
    .join("/");
  const anchored = new RegExp(`^${source}/${escapeRegExp(manifest)}$`, "u");
  return paths.filter((path) => anchored.test(path) && !path.split("/").includes("node_modules"));
}
