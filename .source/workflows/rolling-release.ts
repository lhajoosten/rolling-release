import { defineWorkflow, manual, push, setup } from "@tanstack-source/ci";

const repository = "lhajoosten/rolling-release";
// Enable only in a reviewed change after the repository setup in docs/source-self-consumer.md.
const writesEnabled = false;
const ociRepository = "";
const ociHost = ociRepository ? new URL(ociRepository).hostname : undefined;
const egress = ["source.tanstack.com", "registry.npmjs.org", "nodejs.org"];
const mainPush = push({ branches: ["main"], skipCiPushes: true });
const workflow = defineWorkflow("rolling-release", {
  on: [mainPush, manual()],
  cancelOlderRuns: false,
}).job("proposal", {
  size: "small",
  timeoutMinutes: 5,
  concurrency: { group: "rolling-release-proposal", cancelInProgress: false },
  checkout: { depth: 0 },
  egress,
  vars: ["ROLLING_RELEASE_SOURCE_INSTALLATION", "ROLLING_RELEASE_SOURCE_PULLS"],
  secrets: writesEnabled ? { ROLLING_RELEASE_SOURCE_APP_SECRET: {} } : {},
  steps: [
    setup.node({ version: "26.15.1" }),
    {
      name: "Plan the release from native Source main",
      do: async (ctx) => {
        if (ctx.env.TSS_REPO !== repository || ctx.ref !== "refs/heads/main")
          throw new Error("Release planning requires Rolling Release main");
        if (writesEnabled && ctx.trust !== "protected")
          throw new Error("Release proposals require protected main");
        if (ctx.event === "push") {
          if (!ctx.before) throw new Error("Source did not supply the push base");
          const diff = await ctx.sh
            .nothrow`git diff --quiet ${ctx.before} ${ctx.head} -- .rolling-release/review.json`;
          if (diff.code === 1) return;
          if (diff.code !== 0) throw new Error("Cannot compare the landed release record");
        }
        await ctx.sh`test "$(pnpm --version)" = 12.31.0`;
        await ctx.sh`pnpm install --prod --frozen-lockfile --ignore-scripts`;
        await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
        const pulls = ctx.vars.ROLLING_RELEASE_SOURCE_PULLS ?? "";
        if (!writesEnabled) {
          await ctx.sh`ROLLING_RELEASE_SOURCE_MODE=self-consumer ROLLING_RELEASE_SOURCE_REPOSITORY=${repository} ROLLING_RELEASE_PRODUCER_SHA=${ctx.head} ROLLING_RELEASE_SOURCE_PULLS=${pulls} node src/cli.ts source-preview`;
          return;
        }
        const forge = ctx.env.TSS_FORGE_URL;
        const installation = ctx.vars.ROLLING_RELEASE_SOURCE_INSTALLATION;
        const secret = ctx.secrets.ROLLING_RELEASE_SOURCE_APP_SECRET;
        if (!forge || !installation || !secret)
          throw new Error(
            "Source proposal requires its protected forge context and app installation",
          );
        await ctx.sh`ROLLING_RELEASE_SOURCE_MODE=self-consumer ROLLING_RELEASE_SOURCE_REPOSITORY=${repository} ROLLING_RELEASE_PRODUCER_SHA=${ctx.head} ROLLING_RELEASE_SOURCE_PULLS=${pulls} ROLLING_RELEASE_SOURCE_INSTALLATION=${installation} ROLLING_RELEASE_SOURCE_APP_SECRET=${secret} ROLLING_RELEASE_SOURCE_CREATE_PROPOSAL=true ROLLING_RELEASE_SOURCE_SELF_CONSUMER=true ROLLING_RELEASE_SOURCE_PROTECTED_JOB=true ROLLING_RELEASE_SOURCE_CONTEXT_TRUST=${ctx.trust} ROLLING_RELEASE_SOURCE_CONTEXT_REF=${ctx.ref} ROLLING_RELEASE_SOURCE_CONTEXT_HEAD=${ctx.head} ROLLING_RELEASE_SOURCE_CONTEXT_EVENT=${ctx.event} ROLLING_RELEASE_SOURCE_CONTEXT_FORGE=${forge} node src/cli.ts source-propose`;
      },
    },
  ],
});

const configured = writesEnabled
  ? workflow.job("publish", {
      size: "small",
      timeoutMinutes: 15,
      concurrency: { group: "rolling-release-publication", cancelInProgress: false },
      checkout: { depth: 0 },
      permissions: { push: ["tags"] },
      docker: Boolean(ociHost),
      secrets: ociHost ? { ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: {} } : {},
      egress: [...egress, ...(ociHost ? [ociHost] : [])],
      steps: [
        setup.node({ version: "26.15.1" }),
        {
          name: "Publish the exact landed release",
          do: async (ctx) => {
            if (ctx.event === "manual") return;
            if (
              ctx.event !== "push" ||
              ctx.trust !== "protected" ||
              ctx.ref !== "refs/heads/main" ||
              ctx.env.TSS_REPO !== repository
            )
              throw new Error("Publication requires a protected push to Rolling Release main");
            const forge = ctx.env.TSS_FORGE_URL;
            if (!forge || !ctx.before)
              throw new Error("Source did not supply the protected push context");
            const diff = await ctx.sh
              .nothrow`git diff --quiet ${ctx.before} ${ctx.head} -- .rolling-release/review.json`;
            if (diff.code === 0) return;
            if (diff.code !== 1) throw new Error("Cannot compare the landed release record");
            await ctx.sh`test "$(pnpm --version)" = 12.31.0`;
            await ctx.sh`pnpm install --prod --frozen-lockfile --ignore-scripts`;
            // On retry the newly published tag can already be visible. The publisher
            // validates it against the exact landing and all other stable refs.
            await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
            const auth = ociHost
              ? (ctx.secrets.ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION ?? "")
              : "";
            await ctx.sh`ROLLING_RELEASE_SOURCE_OCI_REPOSITORY=${ociRepository} ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION=${auth} ROLLING_RELEASE_SOURCE_SELF_CONSUMER=true ROLLING_RELEASE_SOURCE_PROTECTED_JOB=true ROLLING_RELEASE_SOURCE_CONTEXT_TRUST=${ctx.trust} ROLLING_RELEASE_SOURCE_CONTEXT_REF=${ctx.ref} ROLLING_RELEASE_SOURCE_CONTEXT_HEAD=${ctx.head} ROLLING_RELEASE_SOURCE_CONTEXT_EVENT=${ctx.event} ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE=${ctx.before} ROLLING_RELEASE_SOURCE_CONTEXT_FORGE=${forge} node src/cli.ts source-protected-publish`;
          },
        },
      ],
    })
  : workflow;

export default configured;
