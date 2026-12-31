import type { ReleasePlanProvider } from "../domain/release-plan/model.ts";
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

function azureRepository(remote: string) {
  const match =
    /^https:\/\/(?:([\w.-]+)@)?dev\.azure\.com\/([\w.-]+)\/([\w.-]+)\/_git\/([\w.-]+)$/u.exec(
      remote,
    ) ??
    /^(?:git@ssh\.dev\.azure\.com:|ssh:\/\/git@ssh\.dev\.azure\.com\/)v3\/([\w.-]+)\/([\w.-]+)\/([\w.-]+)$/u.exec(
      remote,
    );
  if (!match) return null;
  const parts = match.slice(-3);
  if (match.length === 5 && match[1] && match[1] !== parts[0]) return null;
  return parts.every((x) => /^[a-z0-9]/iu.test(x)) ? parts.join("/") : null;
}

export function repositoryFromRemote(
  value: string,
  provider: ReleasePlanProvider = "source",
): string | null {
  const remote = value.replace(/\r?\n$/u, "");
  if (/[\r\n]/u.test(remote)) return null;
  if (provider === "ado") return azureRepository(remote);
  const normalized = remote.replace(/\.git$/u, "");
  const match =
    provider === "github"
      ? /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)$/u.exec(
          normalized,
        )
      : /^(?:https:\/\/source\.tanstack\.com\/|git@source\.tanstack\.com:|ssh:\/\/git@source\.tanstack\.com\/)@?([A-Za-z0-9][\w.-]*\/[A-Za-z0-9][\w.-]*)$/u.exec(
          normalized,
        );
  return match?.[1] ?? null;
}
