export const sourcePilotRepo = "lhajoosten/source-app-pilot";
export const sourcePilotId = "11719152-f6ba-441b-b92a-0b72d1a4cce5";

function protectedForgeBase(env: NodeJS.ProcessEnv) {
  const base = env.ROLLING_RELEASE_SOURCE_CONTEXT_FORGE;
  if (!base || base !== env.TSS_FORGE_URL) return null;
  // The protected workflow copies this value from Source's own ctx.env, never from
  // an input, variable, repository file or Git remote. The runner enforces the
  // credential's destination independently.
  if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?\/api\/v1\/?$/iu.test(base)) return null;
  const url = URL.parse(base);
  return url ? base.replace(/\/$/u, "") : null;
}

type SourceJobRoute =
  | ""
  | "/ci/rules"
  | "/tag-rules"
  | `/pulls/${number}`
  | `/pulls/${number}/checks`
  | `/ci/runs/${string}`
  | `/releases/tags/${string}`;

type PublishedRelease = { tag: string; name: string; body: string; draft: false };

/** Diagnostics are constant labels only. CI credentials and environment values never appear. */
export function sourceJobFailures(env: NodeJS.ProcessEnv, checkout: string | null): string[] {
  const checks: [boolean, string][] = [
    [protectedForgeBase(env) !== null, "Source workflow forge base"],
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

export function requireSourceJob(
  env: NodeJS.ProcessEnv,
  checkout: string | null,
  fetcher: typeof fetch = fetch,
) {
  const failures = sourceJobFailures(env, checkout);
  if (failures.length)
    throw new Error("Source protected job preflight failed: " + failures.join(", "));
  const base = protectedForgeBase(env);
  const token = env.TSS_TOKEN;
  if (!base || !token) throw new Error("Missing protected Source runtime transport");

  async function request(path: SourceJobRoute | "/releases", release?: PublishedRelease) {
    if ((path === "/releases") !== Boolean(release))
      throw new Error("Invalid Source protected release operation");
    if (
      !/^(?:|\/ci\/rules|\/tag-rules|\/pulls\/[1-9]\d*(?:\/checks)?|\/ci\/runs\/[0-9a-f-]{36}|\/releases(?:\/tags\/v\d+\.\d+\.\d+)?)$/u.test(
        path,
      )
    )
      throw new Error("Invalid Source protected repository route");
    const response = await fetcher(base + "/repos/" + sourcePilotRepo + path, {
      method: release ? "POST" : "GET",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      ...(release ? { body: JSON.stringify(release) } : {}),
    }).catch(() => {
      throw new Error("Source protected job could not reach its workflow forge API (" + path + ")");
    });
    if (response.status === 404 && path.startsWith("/releases/tags/")) return null;
    if (!response.ok)
      throw new Error(
        "Source protected job forge API rejected " +
          (path || "repository read") +
          " (HTTP " +
          response.status +
          ")",
      );
    return (await response.json().catch(() => {
      throw new Error("Source protected job forge API did not return JSON (" + path + ")");
    })) as unknown;
  }

  return {
    origin: new URL(base).origin,
    read: (path: SourceJobRoute) => request(path),
    publish: (release: PublishedRelease) => request("/releases", release),
  };
}

export function verifySourceJobRepository(metadata: unknown) {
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
