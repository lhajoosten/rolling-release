import { appendFile, readFile } from "node:fs/promises";
import { readReleaseConfig } from "../src/controller/config.ts";
import { applyCorrection, correctionTarget, planCorrection } from "../src/controller/pr-title.ts";
import { object, repoName } from "../src/controller/remote.ts";

async function eligibleTarget() {
  const env = process.env;
  if (env.GITHUB_EVENT_NAME !== "pull_request") throw new Error("Expected a PR event");
  const event = object(JSON.parse(await readFile(env.GITHUB_EVENT_PATH ?? "", "utf8")));
  const target = correctionTarget(event.pull_request, repoName(env.GITHUB_REPOSITORY));
  if (!target || env.GITHUB_ACTOR === "dependabot[bot]") return null;
  const config = await readReleaseConfig(env.POLICY_ROOT ?? ".", target.base.sha);
  return config.autoCorrectPrTitle ? target : null;
}

async function run() {
  const target = await eligibleTarget();
  if (!target) return;
  const env = process.env;

  if (process.argv[2] === "apply") {
    const title = Buffer.from(env.CORRECTION ?? "", "base64").toString("utf8");
    await applyCorrection(target, title, env.APP_TOKEN ?? "");
    return;
  }

  const title = await planCorrection(target, env.GITHUB_TOKEN ?? "");
  if (!title) {
    console.log(
      "Cannot safely infer the release impact. Set the PR title to type(scope): subject.",
    );
    return;
  }
  // Pass data between trusted steps without embedding PR text in shell commands.
  const encoded = Buffer.from(title).toString("base64");
  await appendFile(env.GITHUB_OUTPUT ?? "", "correction=" + encoded + "\n");
}

await run();
