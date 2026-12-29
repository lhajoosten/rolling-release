import { readSourceResponse } from "./read.ts";
import { selfRepository, selfRepositoryId, sourceObject } from "./remote.ts";

export const sourcePilotRepo = "lhajoosten/source-app-pilot";
export const sourcePilotId = "11719152-f6ba-441b-b92a-0b72d1a4cce5";

function protectedForgeBase(env: NodeJS.ProcessEnv) {
  // The protected workflow copies this value from Source's ctx.env. The runner
  // independently enforces the placeholder's allowed destination.
  const base = env.ROLLING_RELEASE_SOURCE_CONTEXT_FORGE;
  if (!base) return { error: "Source workflow forge base absent from context" };
  if (!env.TSS_FORGE_URL) return { error: "Source workflow forge base absent from runner" };
  if (base !== env.TSS_FORGE_URL)
    return { error: "Source workflow forge base differs from runner" };
  if (!/^https?:\/\/[a-z0-9.-]+(?::[0-9]+)?\/api\/v1\/?$/iu.test(base))
    return { error: "Source workflow forge base has an unexpected scheme or path" };
  const url = URL.parse(base);
  if (
    !url ||
    (url.protocol === "http:" && url.hostname.replace(/\.$/u, "") === "source.tanstack.com")
  )
    return { error: "Source workflow forge base is not an approved runtime URL" };
  // Source's protected runner can supply an internal HTTP route. Do not replace
  // its scheme, promote it to a public host, or follow an HTTP redirect.
  return { url };
}

type SourceJobRoute = "" | "/ci/rules" | "/tag-rules" | `/releases/tags/${string}`;

type DraftProposal = {
  base: "main";
  head: "release/next";
  title: string;
  body: string;
  draft: true;
};
type PublishedRelease = { tag: string; name: string; body: string; draft: false };

/** Diagnostics are constant labels only. CI credentials and environment values never appear. */
export function sourceJobFailures(env: NodeJS.ProcessEnv, checkout: string | null): string[] {
  const forge = protectedForgeBase(env);
  const checks: [boolean, string][] = [
    [Boolean(forge.url), forge.error ?? "Source workflow forge base"],
    [
      env.TSS_REPO === sourcePilotRepo ||
        (env.TSS_REPO === selfRepository && env.ROLLING_RELEASE_SOURCE_SELF_CONSUMER === "true"),
      "exact protected Source repository",
    ],
    [Boolean(env.TSS_TOKEN), "Source run credential present"],
    [
      !/^(?:tsi_|tsp_|tsk_|gfp_|gfa_)/u.test(env.TSS_TOKEN ?? ""),
      "run credential is not a personal or app token",
    ],
    [Boolean(env.TANSTACK_SOURCE_JOB_ID), "Source job ID present"],
    [env.ROLLING_RELEASE_SOURCE_CONTEXT_TRUST === "protected", "Source protected workflow context"],
    [
      ["push", "manual"].includes(env.ROLLING_RELEASE_SOURCE_CONTEXT_EVENT ?? ""),
      "Source protected publication event",
    ],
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
  const { url } = protectedForgeBase(env);
  const repository = env.TSS_REPO === selfRepository ? selfRepository : sourcePilotRepo;
  const token = env.TSS_TOKEN;
  if (!url || !token) throw new Error("Missing protected Source runtime transport");

  const base = url.href.replace(/\/$/u, "");

  async function request(
    path: SourceJobRoute | "/releases" | "/pulls",
    body?: PublishedRelease | DraftProposal,
  ) {
    if ((path === "/releases" || path === "/pulls") !== Boolean(body))
      throw new Error("Invalid Source protected release operation");
    if (!/^(?:|\/ci\/rules|\/tag-rules|\/pulls|\/releases(?:\/tags\/v\d+\.\d+\.\d+)?)$/u.test(path))
      throw new Error("Invalid Source protected repository route");
    const send = () =>
      fetcher(base + "/repos/" + repository + path, {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const response = await (body ? send() : readSourceResponse(send)).catch(() => {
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
    repository,
    read: (path: SourceJobRoute) => request(path),
    publish: (release: PublishedRelease) => request("/releases", release),
    createDraft: (title: string, body: string) => {
      if (
        repository !== selfRepository ||
        !/^chore\(release\): prepare v\d+\.\d+\.\d+$/u.test(title)
      )
        throw new Error("Invalid protected Source proposal operation");
      return request("/pulls", { title, body, base: "main", head: "release/next", draft: true });
    },
  };
}

function repositoryIdentity(repository: string) {
  return repository === selfRepository
    ? { id: selfRepositoryId, visibility: "public" }
    : { id: sourcePilotId, visibility: "private" };
}

export function verifySourceJobRepository(metadata: unknown, repository = sourcePilotRepo) {
  const { id, visibility } = repositoryIdentity(repository);
  if (
    metadata === null ||
    typeof metadata !== "object" ||
    !("id" in metadata) ||
    metadata.id !== id ||
    !("visibility" in metadata) ||
    metadata.visibility !== visibility ||
    !("defaultBranch" in metadata) ||
    metadata.defaultBranch !== "main"
  )
    throw new Error(
      "Source protected job repository response does not match the configured repository",
    );
}

export async function requireSourceMainRule(
  job: Pick<ReturnType<typeof requireSourceJob>, "read">,
  reviewedDraft = false,
) {
  const rules = await job.read("/ci/rules");
  if (
    !Array.isArray(rules) ||
    !rules
      .map(sourceObject)
      .some(
        (rule) =>
          rule.pattern === "main" &&
          rule.requirePull === true &&
          rule.requireUpToDate === true &&
          rule.requireLinearHistory === true &&
          (!reviewedDraft ||
            (rule.dismissStaleApprovals === true &&
              typeof rule.requiredApprovals === "number" &&
              rule.requiredApprovals > 0)),
      )
  )
    throw new Error(
      reviewedDraft
        ? "Stable Source drafts require protected linear main, required approvals and stale-approval dismissal"
        : "Source requires native main pull-request protection with up-to-date linear merges",
    );
}

export async function requireSourceReleaseRules(
  job: Pick<ReturnType<typeof requireSourceJob>, "read">,
) {
  await requireSourceMainRule(job);
  const tags = await job.read("/tag-rules");
  if (!Array.isArray(tags) || !tags.map(sourceObject).some((rule) => rule.pattern === "v*"))
    throw new Error("Source requires native stable tag protection");
}
