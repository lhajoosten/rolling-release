import { artifact, defineWorkflow, manual, push, setup } from "@tanstack-source/ci";

const repository = "lhajoosten/rolling-release";
const egress = ["source.tanstack.com", "registry.npmjs.org", "nodejs.org"];
const mainPush = push({ branches: ["main"], skipCiPushes: true });
const workflow = defineWorkflow("rolling-release", {
  on: [
    mainPush,
    manual({
      inputs: {
        imageCheck: {
          type: "string",
          description: "Build and test an already published landing without pushing",
          default: "",
        },
        retryLanding: {
          type: "string",
          description: "Optional full SHA of the latest merged release to resume",
          default: "",
        },
      },
    }),
  ],
  cancelOlderRuns: false,
}).job("proposal", {
  size: "small",
  timeoutMinutes: 5,
  concurrency: { group: "rolling-release-proposal", cancelInProgress: false },
  checkout: { depth: 0 },
  egress,
  vars: ["ROLLING_RELEASE_SOURCE_PULLS"],
  permissions: { push: ["release/next"], pulls: "create" },
  steps: [
    setup.node({ version: "26.15.1" }),
    {
      name: "Plan the release from native Source main",
      do: async (ctx) => {
        if (ctx.env.TSS_REPO !== repository || ctx.ref !== "refs/heads/main")
          throw new Error("Release planning requires Rolling Release main");
        if (ctx.event === "manual" && (ctx.inputs.retryLanding || ctx.inputs.imageCheck)) return;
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
        if (ctx.trust !== "protected") {
          await ctx.sh`ROLLING_RELEASE_SOURCE_MODE=self-consumer ROLLING_RELEASE_SOURCE_REPOSITORY=${repository} ROLLING_RELEASE_PRODUCER_SHA=${ctx.head} ROLLING_RELEASE_SOURCE_PULLS=${pulls} node src/cli.ts source-preview`;
          return;
        }
        const forge = ctx.env.TSS_FORGE_URL;
        if (!forge) throw new Error("Source did not supply the protected forge context");
        await ctx.sh`ROLLING_RELEASE_SOURCE_MODE=self-consumer ROLLING_RELEASE_SOURCE_REPOSITORY=${repository} ROLLING_RELEASE_PRODUCER_SHA=${ctx.head} ROLLING_RELEASE_SOURCE_PULLS=${pulls} ROLLING_RELEASE_SOURCE_CREATE_PROPOSAL=true ROLLING_RELEASE_SOURCE_SELF_CONSUMER=true ROLLING_RELEASE_SOURCE_PROTECTED_JOB=true ROLLING_RELEASE_SOURCE_CONTEXT_TRUST=${ctx.trust} ROLLING_RELEASE_SOURCE_CONTEXT_REF=${ctx.ref} ROLLING_RELEASE_SOURCE_CONTEXT_HEAD=${ctx.head} ROLLING_RELEASE_SOURCE_CONTEXT_EVENT=${ctx.event} ROLLING_RELEASE_SOURCE_CONTEXT_FORGE=${forge} node src/cli.ts source-propose`;
      },
    },
  ],
});

export default workflow
  .job("publish", {
    outputs: ["landing"],
    size: "small",
    timeoutMinutes: 15,
    concurrency: { group: "rolling-release-publication", cancelInProgress: false },
    checkout: { depth: 0 },
    permissions: { push: ["tags"] },
    egress,
    steps: [
      setup.node({ version: "26.15.1" }),
      {
        name: "Publish the exact landed release",
        do: async (ctx) => {
          const retry = ctx.event === "manual" ? ctx.inputs.retryLanding : "";
          if (ctx.event === "manual" && ctx.inputs.imageCheck) {
            if (retry || !/^[0-9a-f]{40}$/.test(ctx.inputs.imageCheck))
              throw Error("Specify a single published landing");
            ctx.setOutput("landing", ctx.inputs.imageCheck);
            return;
          }
          if (ctx.event === "manual" && !retry) return;
          if (retry && !/^[0-9a-f]{40}$/.test(retry))
            throw new Error("Expected the exact release landing SHA");
          if (
            (ctx.event !== "push" && ctx.event !== "manual") ||
            ctx.trust !== "protected" ||
            ctx.ref !== "refs/heads/main" ||
            ctx.env.TSS_REPO !== repository
          )
            throw new Error("Publication requires protected Rolling Release main");
          const forge = ctx.env.TSS_FORGE_URL;
          if (!forge) throw new Error("Source did not supply the protected forge context");
          const before = ctx.before ?? "";
          if (ctx.event === "push") {
            if (!before) throw new Error("Source did not supply the push base");
            const diff = await ctx.sh
              .nothrow`git diff --quiet ${before} ${ctx.head} -- .rolling-release/review.json`;
            if (diff.code === 0) return;
            if (diff.code !== 1) throw new Error("Cannot compare the landed release record");
          }
          await ctx.sh`test "$(pnpm --version)" = 12.31.0`;
          await ctx.sh`pnpm install --prod --frozen-lockfile --ignore-scripts`;
          // On retry the newly published tag can already be visible. The publisher
          // validates it against the exact landing and all other stable refs.
          await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
          // This repository publishes native Source tags and notes. Docker Hub delivery is verified and authorized separately.
          await ctx.sh`ROLLING_RELEASE_SOURCE_OUTPUT=native ROLLING_RELEASE_SOURCE_RETRY_LANDING=${retry} ROLLING_RELEASE_SOURCE_SELF_CONSUMER=true ROLLING_RELEASE_SOURCE_PROTECTED_JOB=true ROLLING_RELEASE_SOURCE_CONTEXT_TRUST=${ctx.trust} ROLLING_RELEASE_SOURCE_CONTEXT_REF=${ctx.ref} ROLLING_RELEASE_SOURCE_CONTEXT_HEAD=${ctx.head} ROLLING_RELEASE_SOURCE_CONTEXT_EVENT=${ctx.event} ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE=${before} ROLLING_RELEASE_SOURCE_CONTEXT_FORGE=${forge} node src/cli.ts source-protected-publish`;
          ctx.setOutput("landing", retry || ctx.head);
        },
      },
    ],
  })
  .job("docker-hub", {
    needs: ["publish"],
    if: (ctx) => Boolean(ctx.needs.publish?.outputs?.landing),
    environment: "production",
    outputs: ["archiveSha256"],
    docker: true,
    size: "small",
    timeoutMinutes: 45,
    concurrency: { group: "docker-hub-release", cancelInProgress: false },
    checkout: { depth: 0 },
    dependencyCache: false,
    taskCache: false,
    egress: [
      "source.tanstack.com",
      "nodejs.org",
      "download.docker.com",
      "mirror.gcr.io",
      "hub.docker.com",
      "auth.docker.io",
      "registry-1.docker.io",
      "production.cloudflare.docker.com",
      "production.cloudfront.docker.com",
      "docker-images-prod.6aa30f8b08e16409b46e0173d6de2f56.r2.cloudflarestorage.com",
      "registry.npmjs.org",
      "dl-cdn.alpinelinux.org",
    ],
    steps: [
      setup.node({ version: "26.15.1" }),
      {
        name: "Verify the reviewed release, build and test its Linux image",
        do: async (ctx) => {
          const landing = ctx.needs.publish.outputs.landing;
          if (
            ctx.trust !== "protected" ||
            ctx.ref !== "refs/heads/main" ||
            ctx.env.TSS_REPO !== "lhajoosten/rolling-release" ||
            !/^[0-9a-f]{40}$/.test(landing)
          ) {
            throw Error("Expected the protected release job");
          }
          const check = ctx.event === "manual" && ctx.inputs.imageCheck;
          const expected =
            ctx.event === "push"
              ? ctx.head
              : ctx.event === "manual"
                ? check || ctx.inputs.retryLanding
                : "";
          if (landing !== expected) throw Error("Unexpected image landing");
          const mode = check ? "--build" : "--export";
          await ctx.sh`node --test .source/publish-image.test.mjs`;
          await ctx.sh`bash .source/source-docker.sh rolling-release ${landing} ${mode}`;
          if (!check) {
            const result = await ctx.sh.nothrow`sha256sum release-image.tar`;
            const hash = result.stdout.split(" ")[0];
            if (result.code !== 0 || !/^[0-9a-f]{64}$/.test(hash))
              throw Error("Missing image checksum");
            await artifact({
              name: "release-image",
              paths: ["release-image.tar"],
              retentionDays: 3,
            }).do(ctx);
            ctx.setOutput("archiveSha256", hash);
          }
        },
      },
    ],
  });
