import { artifact, defineWorkflow, manual, setup } from "@tanstack-source/ci";

export default defineWorkflow("docker-hub-release-plan", {
  on: [
    manual({
      inputs: {
        project: {
          type: "string",
          description: "rolling-release, lint-gate or upkeep-bot",
          default: "rolling-release",
        },
        tag: { type: "string", description: "Published stable Source tag", default: "" },
        landing: { type: "string", description: "Full reviewed merge commit", default: "" },
      },
    }),
  ],
}).job("verify", {
  size: "small",
  timeoutMinutes: 5,
  egress: ["source.tanstack.com", "hub.docker.com", "nodejs.org"],
  taskCache: false,
  dependencyCache: false,
  steps: [
    setup.node({ version: "26.15.1" }),
    {
      name: "Check the Source release and Docker Hub destination without credentials",
      do: async (ctx) => {
        if (
          ctx.trust !== "protected" ||
          ctx.event !== "manual" ||
          ctx.ref !== "refs/heads/main" ||
          ctx.env.TSS_REPO !== "lhajoosten/rolling-release"
        )
          throw Error("Expected protected main");
        const { project, tag, landing } = ctx.inputs;
        if (
          !["rolling-release", "lint-gate", "upkeep-bot"].includes(project) ||
          !/^v\d+\.\d+\.\d+$/.test(tag) ||
          !/^[a-f0-9]{40}$/.test(landing)
        )
          throw Error("Invalid release inputs");
        await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head} && test ! -e release-image.json && test ! -L release-image.json`;
        await ctx.sh`node --test .source/publish-image.test.mjs`;
        await ctx.sh`node .source/publish-image.mjs --plan ${project} ${tag} ${landing} > release-image.json`;
      },
    },
    artifact({ name: "docker-hub-release-plan", paths: ["release-image.json"], retentionDays: 3 }),
  ],
});
