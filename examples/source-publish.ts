import { defineWorkflow, manual, push, setup } from "@tanstack-source/ci";

// Replace with the reviewed commit containing the protected publisher.
const publisher = "0000000000000000000000000000000000000000";

export default defineWorkflow("rolling-release-pilot", {
  on: [push({ branches: ["main"] }), manual()],
}).job("publish", {
  size: "small",
  timeoutMinutes: 5,
  checkout: {
    depth: 0,
    extra: [{ repo: "lhajoosten/rolling-release", ref: publisher, path: "rolling-release-tool" }],
  },
  permissions: { push: ["tags"] },
  egress: ["source.tanstack.com", "registry.npmjs.org", "nodejs.org"],
  vars: [
    "ROLLING_RELEASE_PILOT_PUBLISH_ENABLED",
    "ROLLING_RELEASE_RECOVER_UNTAGGED",
    "ROLLING_RELEASE_PROPOSAL",
    "ROLLING_RELEASE_APPROVED_HEAD",
    "ROLLING_RELEASE_PLAN_PRODUCER",
    "ROLLING_RELEASE_PULLS",
    "ROLLING_RELEASE_RETRY_LANDING",
  ],
  steps: [
    setup.node({ version: "26.15.1" }),
    {
      name: "Promote and publish the exact reviewed landing",
      do: async (ctx) => {
        if (
          ctx.trust !== "protected" ||
          (ctx.event !== "push" && ctx.event !== "manual") ||
          ctx.ref !== "refs/heads/main" ||
          ctx.env.TSS_REPO !== "lhajoosten/source-app-pilot"
        )
          throw new Error("The publisher requires a protected push of the approved pilot's main");
        const forgeBase = ctx.env.TSS_FORGE_URL;
        if (!forgeBase) throw new Error("Source did not supply its protected workflow forge base");
        await ctx.sh`test "$(pnpm --version)" = 12.31.0`;
        await ctx.sh`pnpm --dir rolling-release-tool install --prod --frozen-lockfile --ignore-scripts`;
        if (ctx.vars.ROLLING_RELEASE_PILOT_PUBLISH_ENABLED !== "true") {
          await ctx.sh`env ROLLING_RELEASE_SOURCE_PROTECTED_JOB=true ROLLING_RELEASE_SOURCE_CONTEXT_TRUST=${ctx.trust} ROLLING_RELEASE_SOURCE_CONTEXT_REF=${ctx.ref} ROLLING_RELEASE_SOURCE_CONTEXT_HEAD=${ctx.head} ROLLING_RELEASE_SOURCE_CONTEXT_FORGE=${forgeBase} node rolling-release-tool/src/cli.ts source-protected-preflight`;
          ctx.summary("Protected pilot checks passed. Release writes are disabled.");
          return;
        }
        const {
          ROLLING_RELEASE_RECOVER_UNTAGGED: recover,
          ROLLING_RELEASE_PROPOSAL: proposal,
          ROLLING_RELEASE_APPROVED_HEAD: approvedHead,
          ROLLING_RELEASE_PLAN_PRODUCER: producer,
          ROLLING_RELEASE_PULLS: pulls,
          ROLLING_RELEASE_RETRY_LANDING: retryLanding,
        } = ctx.vars;
        const retry = ctx.event === "manual";
        const landing = retry ? retryLanding : ctx.head;
        if (!proposal || !approvedHead || !producer || !pulls || !landing)
          throw new Error("The owner must bind the pilot publisher to the exact approved proposal");
        await ctx.sh`env ROLLING_RELEASE_SOURCE_PROTECTED_JOB=true ROLLING_RELEASE_SOURCE_CONTEXT_TRUST=${ctx.trust} ROLLING_RELEASE_SOURCE_CONTEXT_REF=${ctx.ref} ROLLING_RELEASE_SOURCE_CONTEXT_HEAD=${ctx.head} ROLLING_RELEASE_SOURCE_CONTEXT_FORGE=${forgeBase} ROLLING_RELEASE_SOURCE_PROPOSAL=${proposal} ROLLING_RELEASE_SOURCE_APPROVED_HEAD=${approvedHead} ROLLING_RELEASE_PRODUCER_SHA=${producer} ROLLING_RELEASE_SOURCE_LANDING=${landing} ROLLING_RELEASE_SOURCE_RETRY_ONLY=${String(retry)} ROLLING_RELEASE_SOURCE_RECOVER_UNTAGGED=${recover ?? ""} ROLLING_RELEASE_SOURCE_PULLS=${pulls} node rolling-release-tool/src/cli.ts source-protected-publish`;
      },
    },
  ],
});
