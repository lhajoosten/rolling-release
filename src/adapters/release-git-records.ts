import {
  gitObjectFormat,
  isFullGitObjectId,
  type GitObjectFormat,
} from "../domain/git/object-id.ts";
import type { ReleaseGitTag } from "../ports/release-plan.ts";

const tagRefPrefix = "refs/tags/";

export function parseObjectFormat(value: string): GitObjectFormat | null {
  return value === "sha1" || value === "sha256" ? value : null;
}

function parseTag(line: string, format: GitObjectFormat): ReleaseGitTag | null {
  const [refName, objectSha, peeled] = line.split("\0");
  if (!refName?.startsWith(tagRefPrefix) || !isFullGitObjectId(objectSha)) return null;
  const target = peeled || objectSha;
  if (
    !isFullGitObjectId(target) ||
    gitObjectFormat(objectSha) !== format ||
    gitObjectFormat(target) !== format
  )
    return null;
  return {
    name: refName.slice(tagRefPrefix.length),
    objectSha,
    commitSha: target,
    peeled: Boolean(peeled),
  };
}

export function parseTagRecords(stdout: string, format: GitObjectFormat): ReleaseGitTag[] | null {
  const tags: ReleaseGitTag[] = [];
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const tag = parseTag(line, format);
    if (!tag) return null;
    tags.push(tag);
  }
  return tags;
}

export function repositoryFromRemote(value: string): string | null {
  const normalized = value.trim().replace(/\.git$/u, "");
  const scp = /^git@source\.tanstack\.com:@?([^/]+\/[^/]+)$/u.exec(normalized);
  if (scp?.[1]) return scp[1];
  const url =
    /^(?:https|ssh):\/\/(?:[^@/]+@)?source\.tanstack\.com(?::\d+)?\/@?([^/]+\/[^/]+)$/u.exec(
      normalized,
    );
  return url?.[1] ?? null;
}
