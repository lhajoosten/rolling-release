import type { ReleasePlanProvider } from "./model.ts";

interface RepositoryLink {
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
}

export function repositoryUrl({ repository, provider }: RepositoryLink): string {
  const path = repository.split("/").map(encodeURIComponent);
  if (provider === "ado") {
    const [org, project, repo] = path;
    return `https://dev.azure.com/${org}/${project}/_git/${repo}`;
  }
  const origin = provider === "github" ? "https://github.com/" : "https://source.tanstack.com/@";
  return origin + path.join("/");
}

export function releaseComparison(
  target: RepositoryLink & { readonly version: string },
  previous: string,
): string {
  const repository = repositoryUrl(target);
  const range = `v${previous}...v${target.version}`;
  const url =
    target.provider === "ado"
      ? `${repository}/branchCompare?baseVersion=GTv${previous}&targetVersion=GTv${target.version}&_a=files`
      : `${repository}/compare/${range}`;
  return `[${range}](${url})`;
}

export function releaseHeading({ version, date }: { version: string; date: string }): string {
  return `Release: v${version} - (${date})`;
}

const versionHeading = /^ {0,3}##[ \t]+(?:Release:[ \t]+)?\[?v?\d+\.\d+\.\d+(?=$|[ \t\]+-])/u;
const fenceMarker = /^ {0,3}(`{3,}|~{3,})(.*)$/u;

function firstReleaseSection(markdown: string): number {
  let fence: string | undefined;
  for (const match of markdown.matchAll(/^.*$/gmu)) {
    const line = match[0];
    const marker = fenceMarker.exec(line);
    if (marker) {
      const [, delimiter = "", tail = ""] = marker;
      if (fence === undefined) fence = delimiter;
      else if (delimiter.startsWith(fence) && tail.trim() === "") fence = undefined;
      continue;
    }
    if (fence === undefined && versionHeading.test(line)) return match.index;
  }
  return markdown.length;
}

function sectionGap(before: string, newline: string): string {
  if (!before || /\r?\n[ \t]*\r?\n$/u.test(before)) return "";
  return before.endsWith("\n") ? newline : newline + newline;
}

export function insertChangelogSection(historical: string | null, section: string): string {
  const original = historical ?? "";
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const markdown = original.slice(bom.length);
  if (!markdown) return bom + "# Changelog\n\n" + section;

  const index = firstReleaseSection(markdown);
  const before = markdown.slice(0, index);
  const after = markdown.slice(index);
  const newline = /\r?\n/u.exec(markdown)?.[0] ?? "\n";
  const entry = section.replaceAll("\n", newline);
  return bom + before + sectionGap(before, newline) + entry + (after ? newline + after : "");
}
