import { artifact, defineWorkflow, manual, push, setup } from "@tanstack-source/ci";

type Consumer = { project: "lint-gate" | "upkeep-bot"; revision: string };

export function rollingRelease(consumer?: Consumer) {
  const project = consumer?.project ?? "rolling-release";
  const repository = "lhajoosten/" + project;
  if (
    consumer &&
    (!["lint-gate", "upkeep-bot"].includes(project) || !/^[0-9a-f]{40}$/.test(consumer.revision))
  )
    throw Error("Pin the supported release provider to a full commit");
  const directory = consumer ? "release-provider" : ".";
  const checkout = {
    depth: 0,
    ...(consumer
      ? { extra: [{ repo: "lhajoosten/rolling-release", ref: consumer.revision, path: directory }] }
      : {}),
  };
  const runtime = directory + "/integrations/source";
  const planner = runtime + "/release-preview.mjs";
  const install =
    'test "$(pnpm --version)" = 12.31.0 && pnpm install --prod --frozen-lockfile --ignore-scripts';
  const common = { checkout, dependencyCache: false, taskCache: false };

  const egress = ["source.tanstack.com", "registry.npmjs.org", "nodejs.org"];
  const mainPush = push({ branches: ["main"], skipCiPushes: true });
  const workflow = defineWorkflow("rolling-release", {
    on: [
      mainPush,
      manual({
        inputs: {
          preview: {
            type: "boolean",
            description: "Show the plan without creating a proposal",
            default: false,
          },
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
  })
    .job("preview", {
      ...common,
      size: "small",
      timeoutMinutes: 5,
      egress,
      if: (ctx) => ctx.event === "manual" && ctx.inputs.preview,
      steps: [
        setup.node({ version: "26.15.1" }),
        {
          name: "Preview the release without writes",
          do: async (ctx) => {
            if (
              ctx.env.TSS_REPO !== repository ||
              ctx.ref !== "refs/heads/main" ||
              ctx.inputs.imageCheck ||
              ctx.inputs.retryLanding
            )
              throw Error("Expected main and a single release operation");
            if (consumer)
              await ctx.sh`test "$(git -C release-provider rev-parse HEAD)" = ${consumer.revision}`;
            await ctx.sh`cd ${directory} && sh -ec ${install}`;
            await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
            if (consumer) await ctx.sh`node ${planner}`;
            else
              await ctx.sh`ROLLING_RELEASE_SOURCE_MODE=self-consumer ROLLING_RELEASE_SOURCE_REPOSITORY=${repository} ROLLING_RELEASE_PRODUCER_SHA=${ctx.head} node src/cli.ts source-preview`;
          },
        },
      ],
    })
    .job("proposal", {
      if: (ctx) =>
        (ctx.event === "push" ||
          (ctx.event === "manual" &&
            !ctx.inputs.preview &&
            !ctx.inputs.retryLanding &&
            !ctx.inputs.imageCheck)) &&
        (!consumer || ctx.trust === "protected"),
      size: "small",
      timeoutMinutes: 5,
      concurrency: { group: "rolling-release-proposal", cancelInProgress: false },
      ...common,
      egress,
      vars: consumer ? [] : ["ROLLING_RELEASE_SOURCE_PULLS"],
      permissions: { push: ["release/next"], pulls: "create" },
      steps: [
        setup.node({ version: "26.15.1" }),
        {
          name: "Plan the release from native Source main",
          do: async (ctx) => {
            if (ctx.env.TSS_REPO !== repository || ctx.ref !== "refs/heads/main")
              throw new Error("Release planning requires Rolling Release main");
            if (consumer && ctx.trust !== "protected")
              throw Error("Expected a protected draft job");
            if (ctx.event !== "push" && ctx.event !== "manual")
              throw Error("Expected a main push or manual draft");
            if (
              ctx.event === "manual" &&
              (ctx.inputs.preview || ctx.inputs.retryLanding || ctx.inputs.imageCheck)
            )
              return;
            if (ctx.event === "push") {
              if (!ctx.before || !/^[a-f0-9]{40}$/.test(ctx.before))
                throw new Error("Source did not supply the push base");
              const diff = await ctx.sh
                .nothrow`git diff --quiet ${ctx.before} ${ctx.head} -- .rolling-release/review.json`;
              if (diff.code === 1) return;
              if (diff.code !== 0) throw new Error("Cannot compare the landed release record");
            }
            await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head}`;
            if (consumer)
              await ctx.sh`test "$(git -C release-provider rev-parse HEAD)" = ${consumer.revision}`;
            await ctx.sh`cd ${directory} && sh -ec ${install}`;

            await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
            if (consumer) {
              const forge = ctx.env.TSS_FORGE_URL;
              if (!forge) throw Error("Missing native Source transport");
              await ctx.sh`DRAFT_TRUST=${ctx.trust} DRAFT_HEAD=${ctx.head} DRAFT_REF=${ctx.ref} DRAFT_EVENT=${ctx.event} DRAFT_FORGE=${forge} node ${planner} --draft`;
              return;
            }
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

  return workflow
    .job("publish", {
      if: (ctx) =>
        ctx.event === "push" ||
        (ctx.event === "manual" &&
          !ctx.inputs.preview &&
          Boolean(ctx.inputs.retryLanding || ctx.inputs.imageCheck)),
      outputs: ["landing"],
      size: "small",
      timeoutMinutes: 15,
      concurrency: { group: "rolling-release-publication", cancelInProgress: false },
      ...common,
      permissions: { push: ["tags"] },
      egress,
      steps: [
        setup.node({ version: "26.15.1" }),
        {
          name: "Publish the exact landed release",
          do: async (ctx) => {
            if (
              ctx.trust !== "protected" ||
              ctx.ref !== "refs/heads/main" ||
              ctx.env.TSS_REPO !== repository ||
              (ctx.event !== "push" && ctx.event !== "manual")
            )
              throw Error("Publication requires protected main");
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
            const forge = ctx.env.TSS_FORGE_URL;
            if (!forge) throw new Error("Source did not supply the protected forge context");
            const before = ctx.before ?? "";
            if (ctx.event === "push") {
              if (!/^[a-f0-9]{40}$/.test(before))
                throw new Error("Source did not supply the push base");
              const diff = await ctx.sh
                .nothrow`git diff --quiet ${before} ${ctx.head} -- .rolling-release/review.json`;
              if (diff.code === 0) return;
              if (diff.code !== 1) throw new Error("Cannot compare the landed release record");
            }
            await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head}`;
            if (consumer)
              await ctx.sh`test "$(git -C release-provider rev-parse HEAD)" = ${consumer.revision}`;
            await ctx.sh`cd ${directory} && sh -ec ${install}`;

            // On retry the newly published tag can already be visible. The publisher
            // validates it against the exact landing and all other stable refs.
            await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
            if (consumer)
              await ctx.sh`DRAFT_TRUST=${ctx.trust} DRAFT_HEAD=${ctx.head} DRAFT_REF=${ctx.ref} DRAFT_EVENT=${ctx.event} DRAFT_FORGE=${forge} PUSH_BASE=${before} RETRY_LANDING=${retry} node ${planner} --publish`;
            else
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
      ...common,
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
        ...(consumer
          ? [
              "deb.debian.org",
              "index.crates.io",
              "static.crates.io",
              ...(project === "lint-gate"
                ? ["archive.ubuntu.com", "security.ubuntu.com"]
                : ["static.rust-lang.org"]),
            ]
          : ["registry.npmjs.org", "dl-cdn.alpinelinux.org"]),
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
              ctx.env.TSS_REPO !== repository ||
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
            if (consumer)
              await ctx.sh`test "$(git -C release-provider rev-parse HEAD)" = ${consumer.revision}`;
            await ctx.sh`node --test ${runtime}/publish-image.test.mjs`;
            await ctx.sh`bash ${runtime}/source-docker.sh ${project} ${landing} ${mode}`;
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
}

// Plan-only callers never register a push trigger or a job with write permissions.
type Image = { name: string; title: string; description: string; dockerfile?: string };
export function releasePlan({
  repository,
  images,
  previewRevision,
}: {
  repository: string;
  images: Image[];
  previewRevision?: string;
}) {
  if (
    !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(repository) ||
    !images.length ||
    new Set(images.map((image) => image.name)).size !== images.length ||
    images.some(
      (image) =>
        !/^[a-z][a-z0-9-]*$/.test(image.name) ||
        (image.dockerfile && !/^([a-z0-9_-]+\/)*Dockerfile$/.test(image.dockerfile)),
    )
  )
    throw Error("Invalid Docker Hub build target");
  if (
    previewRevision !== undefined &&
    (repository !== "lhajoosten/product-tree" || !/^[0-9a-f]{40}$/.test(previewRevision))
  )
    throw Error("Pin a supported preview to a full commit");

  const workflow = defineWorkflow("rolling-release", {
    on: [
      manual({
        inputs: previewRevision
          ? {
              preview: {
                type: "boolean",
                default: false,
                description: "Verify merged pull requests instead of preparing build metadata",
              },
            }
          : {},
      }),
    ],
  }).job("metadata", {
    size: "small",
    timeoutMinutes: 3,
    egress: [],
    taskCache: false,
    dependencyCache: false,
    if: (ctx) => !ctx.inputs.preview,
    steps: [
      {
        name: "Prepare Docker Hub build metadata",
        do: async (ctx) => {
          if (
            ctx.trust !== "protected" ||
            ctx.event !== "manual" ||
            ctx.ref !== "refs/heads/main" ||
            ctx.env.TSS_REPO !== repository ||
            !/^[a-f0-9]{40}$/.test(ctx.head)
          )
            throw Error("Expected protected main");
          const version = "sha-" + ctx.head;
          const group = { default: { targets: images.map((image) => image.name) } };
          const target = Object.fromEntries(
            images.map((image) => [
              image.name,
              {
                context: ".",
                dockerfile: image.dockerfile ?? "Dockerfile",
                platforms: ["linux/amd64"],
                tags: [
                  "docker.io/" +
                    repository +
                    ":" +
                    (images.length > 1 ? image.name + "-" : "") +
                    version,
                ],
                labels: {
                  "org.opencontainers.image.title": image.title,
                  "org.opencontainers.image.description": image.description,
                  "org.opencontainers.image.source": "https://source.tanstack.com/@" + repository,
                  "org.opencontainers.image.revision": ctx.head,
                  "org.opencontainers.image.version": version,
                },
              },
            ]),
          );
          await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head} && git diff --quiet HEAD -- && test ! -e docker-hub.json && test ! -L docker-hub.json && printf '%s' ${JSON.stringify({ group, target })} > docker-hub.json`;
        },
      },
      artifact({ name: "docker-hub-metadata", paths: ["docker-hub.json"], retentionDays: 3 }),
    ],
  });
  if (!previewRevision) return workflow;
  return workflow.job("preview", {
    size: "small",
    timeoutMinutes: 5,
    dependencyCache: false,
    taskCache: false,
    checkout: {
      depth: 0,
      extra: [
        { repo: "lhajoosten/rolling-release", ref: previewRevision, path: "release-provider" },
      ],
    },
    egress: ["source.tanstack.com", "registry.npmjs.org", "nodejs.org"],
    if: (ctx) => ctx.inputs.preview === true,
    steps: [
      setup.node({ version: "26.15.1" }),
      {
        name: "Verify the release range without writes",
        do: async (ctx) => {
          if (
            ctx.trust !== "protected" ||
            ctx.event !== "manual" ||
            ctx.ref !== "refs/heads/main" ||
            ctx.env.TSS_REPO !== repository ||
            !/^[a-f0-9]{40}$/.test(ctx.head)
          )
            throw Error("Expected protected main");
          await ctx.sh`test "$(git rev-parse HEAD)" = ${ctx.head} && test "$(git -C release-provider rev-parse HEAD)" = ${previewRevision}`;
          await ctx.sh`cd release-provider && test "$(pnpm --version)" = 12.31.0 && pnpm install --prod --frozen-lockfile --ignore-scripts`;
          await ctx.sh`git fetch --no-tags --no-write-fetch-head origin 'refs/tags/*:refs/tags/*'`;
          await ctx.sh`node release-provider/integrations/source/release-preview.mjs`;
        },
      },
    ],
  });
}
