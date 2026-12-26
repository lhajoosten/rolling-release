import { execFileSync } from "node:child_process";

export const sourcePilotApi = "https://source.tanstack.com/api/v1";
export const sourcePilotRepo = "lhajoosten/source-app-pilot";
export const sourcePilotId = "11719152-f6ba-441b-b92a-0b72d1a4cce5";

/** Diagnostics are constant labels only. CI credentials and environment values never appear. */
export function sourceJobFailures(env: NodeJS.ProcessEnv, checkout: string | null): string[] {
  const checks: [boolean, string][] = [
    [env.TSS_REPO === sourcePilotRepo, "exact pilot repository"],
    [Boolean(env.TSS_TOKEN), "Source run credential present"],
    [
      !/^(?:tsi_|tsp_|tsk_|gfp_|gfa_)/u.test(env.TSS_TOKEN ?? ""),
      "run credential is not a personal or app token",
    ],
    [Boolean(env.TANSTACK_SOURCE_JOB_ID), "Source job ID present"],
    [env.ROLLING_RELEASE_SOURCE_CONTEXT_TRUST === "protected", "Source protected workflow context"],
    [env.ROLLING_RELEASE_SOURCE_CONTEXT_REF === "refs/heads/main", "Source protected main ref"],
    [
      Boolean(env.TANSTACK_SOURCE_SHA) &&
        env.ROLLING_RELEASE_SOURCE_CONTEXT_HEAD === env.TANSTACK_SOURCE_SHA,
      "workflow context head equals Source job SHA",
    ],
    [env.ROLLING_RELEASE_SOURCE_PROTECTED_JOB === "true", "protected workflow invocation flag"],
    [!env.ROLLING_RELEASE_SOURCE_APP_SECRET, "app secret absent"],
    [Boolean(checkout) && checkout === env.TANSTACK_SOURCE_SHA, "checkout equals Source event SHA"],
  ];
  return checks.filter(([ok]) => !ok).map(([, label]) => label);
}

export function requireSourceJob(env: NodeJS.ProcessEnv, checkout: string | null) {
  const failures = sourceJobFailures(env, checkout);
  if (failures.length)
    throw new Error("Source protected job preflight failed: " + failures.join(", "));
}

export async function verifySourceJobRepository(token: string, request: typeof fetch = fetch) {
  const response = await request(sourcePilotApi + "/repos/" + sourcePilotRepo, {
    method: "GET",
    headers: { authorization: "Bearer " + token, accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Error("Source protected job could not reach the canonical HTTPS repository endpoint");
  });
  if (!response.ok)
    throw new Error("Source protected job repository read rejected (HTTP " + response.status + ")");
  const metadata: unknown = await response.json().catch(() => null);
  if (
    !metadata ||
    typeof metadata !== "object" ||
    !("id" in metadata) ||
    metadata.id !== sourcePilotId ||
    !("visibility" in metadata) ||
    metadata.visibility !== "private" ||
    !("defaultBranch" in metadata) ||
    metadata.defaultBranch !== "main"
  )
    throw new Error("Source protected job repository response does not match the private pilot");
}

if (import.meta.main) {
  const checkout = execFileSync("git", ["--no-replace-objects", "rev-parse", "HEAD"], {
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  requireSourceJob(process.env, checkout);
  const token = process.env.TSS_TOKEN;
  if (!token) throw new Error("Source run credential missing after preflight");
  await verifySourceJobRepository(token);
  console.log("Source protected job preflight passed");
}
