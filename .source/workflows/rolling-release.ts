import { artifact, defineWorkflow, manual, push, setup } from "@tanstack-source/ci";

// The protected job generates the exact proposal. The installed App independently
// regenerates it before publishing the draft, keeping App credentials off CI.
export default defineWorkflow("rolling-release", {
  on: [
    push({ branches: ["main"], skipCiPushes: true }),
    manual({
      inputs: {
        preview: { type: "boolean", description: "Preview only", default: false },
        retryLanding: {
          type: "string",
          description:
            "Retry the release at main or its direct parent after a publisher-only repair",
          default: "",
        },
        imageCheck: {
          type: "string",
          description: "Reserved until image qualification",
          default: "",
        },
      },
    }),
  ],
  cancelOlderRuns: false,
})
  .job("plan", {
    // Source gates its native pull list on the protected job pull permission.
    // The planner only makes GET requests. The installed App owns draft creation.
    permissions: { pulls: "create" },
    size: "small",
    timeoutMinutes: 10,
    checkout: { depth: 0 },
    dependencyCache: false,
    taskCache: false,
    concurrency: { group: "rolling-release-proposal", cancelInProgress: false },
    egress: ["source.tanstack.com", "registry.npmjs.org", "nodejs.org"],
    steps: [
      setup.node({ version: "26.15.1" }),
      {
        name: "Generate the proposal using the protected Source transport",
        do: async (ctx) => {
          if (
            ctx.trust !== "protected" ||
            ctx.ref !== "refs/heads/main" ||
            ctx.env.TSS_REPO !== "lhajoosten/rolling-release" ||
            (ctx.event !== "manual" && ctx.event !== "push")
          )
            throw Error("Expected a protected Rolling Release main event");
          if (ctx.event === "manual" && ctx.inputs.retryLanding) return;
          if (ctx.event === "manual" && ctx.inputs.imageCheck)
            throw Error("Release and image retries require qualified V2 adapters (#286, #287)");
          await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head}`;
          if (ctx.event === "push") {
            if (!ctx.before || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ctx.before))
              throw Error("Missing push base");
            await ctx.sh`git merge-base --is-ancestor ${ctx.before} ${ctx.head}`;
            const diff = await ctx.sh
              .nothrow`git diff --quiet ${ctx.before} ${ctx.head} -- .rolling-release/review.json`;
            if (diff.code === 1) return;
            if (diff.code !== 0) throw Error("Unreadable release range");
          }
          await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
          await ctx.sh`if ! git symbolic-ref -q HEAD >/dev/null; then if git show-ref --verify --quiet refs/heads/main; then git switch main; else git switch -c main; fi; fi`;
          const mode = ctx.event === "manual" && ctx.inputs.preview === true ? "preview" : "push";
          await ctx.sh`bash scripts/source-self.sh ${ctx.head} ${mode}`;
        },
      },
    ],
  })
  .job("publish", {
    size: "small",
    timeoutMinutes: 5,
    checkout: { depth: 0 },
    permissions: { push: ["tags"], pulls: "create" },
    dependencyCache: false,
    taskCache: false,
    egress: ["source.tanstack.com"],
    concurrency: { group: "rolling-release-publication", cancelInProgress: false },
    steps: [
      {
        name: "Verify and publish the merged App release",
        do: async (ctx) => {
          if (
            ctx.trust !== "protected" ||
            ctx.ref !== "refs/heads/main" ||
            ctx.env.TSS_REPO !== "lhajoosten/rolling-release"
          )
            throw Error("Expected protected Rolling Release main");
          if (ctx.event === "manual") {
            if (!ctx.inputs.retryLanding) return;
            if (
              !/^[a-f0-9]{40}$/.test(ctx.inputs.retryLanding) ||
              ctx.inputs.preview ||
              ctx.inputs.imageCheck
            )
              throw Error("Expected exact release landing");
          } else {
            if (ctx.event !== "push" || !ctx.before) throw Error("Missing protected push");
            const diff = await ctx.sh
              .nothrow`git diff --quiet ${ctx.before} ${ctx.head} -- .rolling-release/review.json`;
            if (diff.code === 0) return;
            if (diff.code !== 1) throw Error("Unreadable release range");
            await ctx.sh`test "$(git rev-parse HEAD^)" = ${ctx.before}`;
          }
          const landing = ctx.event === "manual" ? ctx.inputs.retryLanding : ctx.head;
          await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head}`;
          await ctx.sh`RR_LANDING=${landing} node scripts/source-publish.mjs`;
          await artifact({
            name: "release-evidence",
            paths: ["release-receipt.json", ".rolling-release/review.json"],
            retentionDays: 90,
          }).do(ctx);
        },
      },
    ],
  });
