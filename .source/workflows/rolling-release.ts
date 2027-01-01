import { defineWorkflow, manual, push, setup } from "@tanstack-source/ci";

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
          description: "Reserved until publication qualification",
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
}).job("plan", {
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
      name: "Generate the protected Source proposal without credentials",
      do: async (ctx) => {
        if (
          ctx.trust !== "protected" ||
          ctx.ref !== "refs/heads/main" ||
          ctx.env.TSS_REPO !== "lhajoosten/rolling-release" ||
          (ctx.event !== "manual" && ctx.event !== "push")
        )
          throw Error("Expected a protected Rolling Release main event");
        if (ctx.event === "manual" && (ctx.inputs.retryLanding || ctx.inputs.imageCheck))
          throw Error("Release and image retries require qualified V2 adapters (#286, #287)");
        await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head}`;
        if (ctx.event === "push") {
          if (!ctx.before || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ctx.before))
            throw Error("Missing push base");
          await ctx.sh`git merge-base --is-ancestor ${ctx.before} ${ctx.head}`;
          const diff = await ctx.sh
            .nothrow`git diff --quiet ${ctx.before} ${ctx.head} -- .rolling-release/review.json`;
          if (diff.code !== 0)
            throw Error("Review change or unreadable range. Verify publication separately (#286)");
        }
        await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
        await ctx.sh`if ! git symbolic-ref -q HEAD >/dev/null; then if git show-ref --verify --quiet refs/heads/main; then git switch main; else git switch -c main; fi; fi`;
        const mode = ctx.event === "manual" && ctx.inputs.preview === true ? "preview" : "push";
        await ctx.sh`env -i PATH="$PATH" HOME="$(mktemp -d)" GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 bash scripts/source-self.sh ${ctx.head} ${mode}`;
      },
    },
  ],
});
