import { object, type Remote, sha } from "./remote.ts";

function isLanding(pull: Record<string, unknown>, repository: string, landing: string): boolean {
  if (
    pull.state !== "closed" ||
    typeof pull.merged_at !== "string" ||
    pull.merge_commit_sha !== landing
  )
    return false;
  const base = object(pull.base);
  return base.ref === "main" && object(base.repo).full_name === repository;
}

function protectedLanding(event: Record<string, unknown>) {
  if (process.env.GITHUB_EVENT_NAME !== "push" || process.env.GITHUB_REF_PROTECTED !== "true")
    throw new Error("Release routing requires a protected push");
  if (event.ref !== "refs/heads/main" || process.env.GITHUB_REF !== event.ref)
    throw new Error("Release routing requires a push to main");
  if (event.created !== false || event.deleted !== false || event.forced !== false)
    throw new Error("Release routing requires an ordinary branch update");
  const landing = sha(event.after);
  if (landing !== process.env.GITHUB_SHA) throw new Error("Push landing does not match the run");
  return landing;
}

export async function mergedPushPull(remote: Remote, event: Record<string, unknown>) {
  const landing = protectedLanding(event);
  const results = await remote.request(`commits/${landing}/pulls?per_page=100`);
  const number = uniqueLandingNumber(results, remote.repository, landing);
  if (number === null) return null;
  const pull = object(await remote.request(`pulls/${number}`));
  if (
    pull.number !== number ||
    pull.merged !== true ||
    !isLanding(pull, remote.repository, landing)
  )
    throw new Error("Merged PR no longer matches the push landing");
  return pull;
}

function uniqueLandingNumber(results: unknown, repository: string, landing: string) {
  if (!Array.isArray(results) || results.length >= 100)
    throw new Error("Incomplete push landing associations");
  const matches = results.map(object).filter((pull) => isLanding(pull, repository, landing));
  if (matches.length > 1) throw new Error("Ambiguous push landing associations");
  const match = matches[0];
  if (!match) return null;
  const number = match.number;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0)
    throw new Error("Invalid landing PR number");
  return number;
}
