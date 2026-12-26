import { execFileSync } from "node:child_process";

export const sourcePilotApi = "https://source.tanstack.com/api/v1";
export const sourcePilotRepo = "lhajoosten/source-app-pilot";

/** Diagnostics are constant labels only. CI credentials and environment values never appear. */
export function sourceJobFailures(env: NodeJS.ProcessEnv, checkout: string | null): string[] {
  const checks: [boolean, string][] = [
    [env.TSS_FORGE_URL?.replace(/\/$/u, "") === sourcePilotApi, "canonical Source REST origin"],
    [env.TSS_REPO === sourcePilotRepo, "exact pilot repository"],
    [Boolean(env.TSS_TOKEN), "Source run credential present"],
    [
      !/^(?:tsi_|tsp_|tsk_|gfp_|gfa_)/u.test(env.TSS_TOKEN ?? ""),
      "run credential is not a personal or app token",
    ],
    [Boolean(env.TANSTACK_SOURCE_JOB_ID), "Source job ID present"],
    [env.TANSTACK_SOURCE_REF === "refs/heads/main", "Source protected main ref"],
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

if (import.meta.main) {
  const checkout = execFileSync("git", ["--no-replace-objects", "rev-parse", "HEAD"], {
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  requireSourceJob(process.env, checkout);
  console.log("Source protected job preflight passed");
}
