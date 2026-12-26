import { defineWorkflow, manual, push, setup } from "@tanstack-source/ci";

// Replace with the reviewed commit containing the protected publisher.
const publisher = "0000000000000000000000000000000000000000";

// Optional: set the reviewed private OCI repository and provision the protected Docker runner.
const ociRepository = "";
const ociHost = ociRepository ? new URL(ociRepository).hostname : undefined;

export default defineWorkflow("rolling-release-pilot", {
  // Source allows a direct protected-CI push as an exception to requirePull.
  cancelOlderRuns: false,
  on: [push({ branches: ["main"], skipCiPushes: true }), manual()],
}).job("publish", {
  size: "small",
  timeoutMinutes: 5,
  concurrency: { group: "rolling-release-publication", cancelInProgress: false },
  docker: Boolean(ociHost),
  secrets: ociHost ? { ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: {} } : {},
  checkout: {
    depth: 0,
    extra: [{ repo: "lhajoosten/rolling-release", ref: publisher, path: "rolling-release-tool" }],
  },
  permissions: { push: ["tags"] },
  egress: [
    "source.tanstack.com",
    "registry.npmjs.org",
    "nodejs.org",
    ...(ociHost ? [ociHost] : []),
  ],
  vars: ["ROLLING_RELEASE_PILOT_PUBLISH_ENABLED", "ROLLING_RELEASE_RETRY_LANDING"],
  steps: [
    setup.node({ version: "26.15.1" }),
    {
      name: "Publish the exact merged release landing",
      do: async (ctx) => {
        if (
          ctx.trust !== "protected" ||
          (ctx.event !== "push" && ctx.event !== "manual") ||
          ctx.ref !== "refs/heads/main" ||
          ctx.env.TSS_REPO !== "lhajoosten/source-app-pilot"
        )
          throw new Error("The publisher requires protected pilot main");
        const forgeBase = ctx.env.TSS_FORGE_URL;
        if (!forgeBase) throw new Error("Source did not supply its protected workflow forge base");
        await ctx.sh`test "$(pnpm --version)" = 12.31.0`;
        await ctx.sh`pnpm --dir rolling-release-tool install --prod --frozen-lockfile --ignore-scripts`;
        const ociAuthorization = ociHost
          ? (ctx.secrets.ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION ?? "")
          : "";
        const retryLanding = ctx.vars.ROLLING_RELEASE_RETRY_LANDING ?? "";
        const command =
          ctx.vars.ROLLING_RELEASE_PILOT_PUBLISH_ENABLED === "true"
            ? "source-protected-publish"
            : "source-protected-preflight";
        await ctx.sh`env ROLLING_RELEASE_SOURCE_OCI_REPOSITORY=${ociRepository} ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION=${ociAuthorization} ROLLING_RELEASE_SOURCE_PROTECTED_JOB=true ROLLING_RELEASE_SOURCE_CONTEXT_TRUST=${ctx.trust} ROLLING_RELEASE_SOURCE_CONTEXT_REF=${ctx.ref} ROLLING_RELEASE_SOURCE_CONTEXT_HEAD=${ctx.head} ROLLING_RELEASE_SOURCE_CONTEXT_EVENT=${ctx.event} ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE=${ctx.before ?? ""} ROLLING_RELEASE_SOURCE_CONTEXT_FORGE=${forgeBase} ROLLING_RELEASE_PRODUCER_SHA=${publisher} ROLLING_RELEASE_SOURCE_RETRY_LANDING=${retryLanding} node rolling-release-tool/src/cli.ts ${command}`;
      },
    },
  ],
});
