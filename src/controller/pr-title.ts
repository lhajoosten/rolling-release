import { type GitHubRead, requestGitHubJson } from "../github.ts";
import { pullRequestImpact } from "../release/core.ts";
import { suggestTitle } from "../release/title-correction.ts";
import { object, repoName, sha } from "./remote.ts";

function branch(value: unknown, repository: string) {
  const { ref, repo, sha: commit } = object(value);
  if (!repo || object(repo).full_name !== repository || typeof ref !== "string") return null;
  return { ref, sha: sha(commit) };
}

function ordinaryPull(value: unknown, repository: string) {
  const pull = object(value);
  const head = branch(pull.head, repository);
  const base = branch(pull.base, repository);
  if (!head || base?.ref !== "main" || pull.state !== "open") return null;
  if (["release/next", "release/changelog-backfill"].includes(head.ref)) return null;
  if (object(pull.user).login === "dependabot[bot]") return null;
  return { head, base };
}

export function correctionTarget(value: unknown, repository: string) {
  const refs = ordinaryPull(value, repoName(repository));
  if (!refs) return null;
  const { number, title, commits } = object(value);
  if (typeof title !== "string" || pullRequestImpact(title)) return null;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0)
    throw new Error("Invalid PR number");
  const url = "https://api.github.com/repos/" + repository + "/pulls/" + number;
  return { ...refs, url, repository, number, title, commits };
}

type Target = NonNullable<ReturnType<typeof correctionTarget>>;

export async function planCorrection(target: Target, token: string, read: GitHubRead = fetch) {
  const { title, head, commits, url } = target;
  const normalized = suggestTitle(title, head.ref, []);
  if (normalized) return normalized;
  // Never infer intent from a partial page or a different revision.
  if (typeof commits !== "number" || commits < 1 || commits > 100) return null;
  const { data, next } = await requestGitHubJson(
    url + "/commits?per_page=100",
    token,
    { method: "GET" },
    read,
  );
  if (
    next ||
    !Array.isArray(data) ||
    data.length !== commits ||
    object(data.at(-1)).sha !== head.sha
  )
    return null;
  const messages = data.map((item) => {
    const { message } = object(object(item).commit);
    if (typeof message !== "string") throw new Error("Invalid PR commit message");
    return message;
  });
  return suggestTitle(title, head.ref, messages);
}

function matches(target: Target, data: unknown, title: string) {
  const refs = ordinaryPull(data, target.repository);
  const pull = object(data);
  return (
    refs?.head.sha === target.head.sha &&
    refs.head.ref === target.head.ref &&
    refs.base.sha === target.base.sha &&
    pull.number === target.number &&
    pull.title === title
  );
}

export async function applyCorrection(
  target: Target,
  title: string,
  token: string,
  read: GitHubRead = fetch,
) {
  if (!token || !pullRequestImpact(title))
    throw new Error("Missing App token or invalid correction");
  const current = async () =>
    (await requestGitHubJson(target.url, token, { method: "GET" }, read)).data;
  // GitHub has no atomic compare-and-set for PR titles. Never retry a PATCH.
  if (!matches(target, await current(), target.title)) return;
  await requestGitHubJson(target.url, token, { method: "PATCH", body: { title } }, read);
  if (!matches(target, await current(), title))
    throw new Error(
      "Could not confirm the corrected title on the same head. Review the PR and rerun validation.",
    );
}
