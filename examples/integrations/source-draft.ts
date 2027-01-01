import { defineWorkflow, manual } from "@tanstack-source/ci";

export default defineWorkflow("rr-draft", {
  on: [manual({ inputs: {} })],
}).job("open", {
  size: "small",
  timeoutMinutes: 3,
  permissions: { pulls: "create" },
  dependencyCache: false,
  taskCache: false,
  egress: ["source.tanstack.com"],
  concurrency: { group: "rr-protected-preview", cancelInProgress: false },
  steps: [
    {
      name: "Open or verify the reviewed preview",
      do: async (ctx) => {
        if (
          ctx.trust !== "protected" ||
          ctx.event !== "manual" ||
          ctx.ref !== "refs/heads/rr-preview/controller" ||
          ctx.env.TSS_REPO !== "REPLACE_OWNER/REPLACE_REPO"
        )
          throw Error("Invalid preview context");
        await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head}`;
        await ctx.sh`RR_PREVIEW_CONTEXT=protected-manual RR_PREVIEW_FORGE=${ctx.env.TSS_FORGE_URL} node scripts/source-draft.ts .source/preview.json REPLACE_WITH_REVIEWED_SHA256`;
      },
    },
  ],
});
