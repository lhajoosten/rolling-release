import { producerAt } from "./consumer.mjs";
const targetRepository = process.env.TSS_REPO;
import { execFileSync } from "node:child_process";
import { boundary } from "../../src/controller/cycle.ts";
import { readReleaseConfig } from "../../src/controller/config.ts";
import { selfPullNumbers } from "../../src/source/self-consumer.ts";
import { sourceChanges, planSource } from "../../src/source/preview.ts";
import { mergedPull, sourceCommit, sourceLandingPath } from "../../src/source/remote.ts";
import { stableDraft } from "./release-envelope.mjs";
import { readSourceResponse } from "../../src/source/read.ts";

export async function inspect(root, repository, read, draft = false) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const source = git("rev-parse", "HEAD");
  const producer = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: new URL("../../", import.meta.url),
    encoding: "utf8",
  }).trim();
  if (producerAt(root, source) !== producer) throw Error("Wrong release planner checkout");
  const rebuild = (base, numbers) =>
    compute(
      root,
      repository,
      read,
      producerAt(root, base),
      base,
      numbers,
      repository !== "lhajoosten/product-tree",
    );
  const plan = await rebuild(source, await selfPullNumbers(root, "", read));
  if (draft) {
    const { propose } = await import("./release-draft.mjs");
    return propose(root, plan, read, rebuild);
  }
  return {
    kind: plan.kind,
    source,
    baseline: plan.baseline,
    previousVersion: plan.previousVersion,
    version: plan.review?.version,
    pulls: plan.changes.map((item) => item.number),
    writes: plan.writes,
  };
}

// Source verifies the complete landing range even for a historical review.
export async function compute(root, repository, read, producer, source, numbers, stable = false) {
  const config = await readReleaseConfig(root, source);
  const { baseline, previousVersion } = await boundary(root, source, config.startSha);
  const pulls = [];
  for (const n of numbers) {
    const pull = mergedPull(await read("/pulls/" + n), n);
    if (pull.headRepository !== repository) throw Error("Review cross-repository landing");
    pulls.push({ ...pull, repository, state: "merged", base: "main" });
  }
  async function tree(head) {
    if (!/^[0-9a-f]{40}$/.test(head)) throw Error("Invalid original head");
    const commit = await read("/commits/" + head);
    if (commit.sha !== head || !/^[0-9a-f]{40}$/.test(commit.tree))
      throw Error("Cannot verify original tree");
    return commit.tree;
  }
  const changes = await sourceChanges({
    root,
    repository,
    baseline,
    source,
    rows: pulls,
    readSquashedHeadTree: tree,
    readNativeSourceHead: async (head) => sourceCommit(await read("/commits/" + head), head),
  });
  const plan = await planSource({
    root,
    repository,
    producer,
    source,
    baseline,
    previousVersion,
    changes,
    config,
    provider: "source",
  });
  if (stable && plan.kind === "release") {
    const path = ".rolling-release/review.json";
    const record = JSON.parse(plan.files.get(path));
    plan.files.set(path, JSON.stringify({ ...record, proposal: stableDraft }, null, 2) + "\n");
  }
  return { ...plan, previousVersion };
}

// The public API supplies evidence for this public repository. Keep the
// native job credential confined to the Source runner's own transport.
const endpoint = "https://source.tanstack.com/api/v1/repos/" + targetRepository;
export const read = async (path) => {
  if (
    path !== "" &&
    path !== "/pulls?state=open&head=release%2Fnext" &&
    !/^\/releases\/tags\/v\d+\.\d+\.\d+$/.test(path) &&
    !sourceLandingPath(path) &&
    !/^\/(?:pulls\/[1-9]\d*\/checks|issues\/[1-9]\d*)$/.test(path) &&
    !/^\/commits\/[0-9a-f]{40}$/.test(path)
  ) {
    throw Error("Unsupported request");
  }
  const response = await readSourceResponse(
    () =>
      fetch(endpoint + path, {
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      }),
    { retryMissing: path.startsWith("/pulls/") },
  );
  if (!response.ok) throw Error("Source release evidence unavailable, HTTP " + response.status);
  return response.json();
};
if (import.meta.main) {
  // Only a no-argument preview can run outside the publisher allowlist.
  const identity =
    targetRepository === "lhajoosten/product-tree" && process.argv.length === 2
      ? "65f6f987-039c-4e0f-b82c-3f9479bf11f8"
      : (await import("./release-draft.mjs")).identity;
  const project = await read("");
  if (project.id !== identity || project.visibility !== "public") {
    throw Error("Expected the public Source repository");
  }
  if (process.argv[2] === "--publish") {
    const { publish } = await import("./release-publish.mjs");
    console.log(JSON.stringify(await publish(process.cwd(), read, compute)));
  } else if (process.argv[2] === "--inspect-landing") {
    const { reconstruct } = await import("./release-publish.mjs");
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const { tag, landing, number } = await reconstruct(
      process.cwd(),
      head,
      process.argv[3],
      null,
      read,
      compute,
    );
    console.log(JSON.stringify({ tag, landing, number, writes: false }));
  } else {
    console.log(
      JSON.stringify(
        await inspect(process.cwd(), targetRepository, read, process.argv[2] === "--draft"),
      ),
    );
  }
}
