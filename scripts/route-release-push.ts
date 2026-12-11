import { appendFile, readFile } from "node:fs/promises";
import { mergedPushPull } from "../src/controller/push.ts";
import { object, Remote, repoName } from "../src/controller/remote.ts";

const remote = new Remote(
  repoName(process.env.GITHUB_REPOSITORY),
  process.env.GITHUB_TOKEN ?? "",
  process.env.ROLLING_RELEASE_BOT ?? "",
);
const event = object(JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH ?? "", "utf8")));
const pull = await mergedPushPull(remote, event);
let kind = "none";
if (pull) kind = remote.owned(pull, "release/next") ? "promote" : "propose";
else console.log("No exact merged PR found for this push. No release writes scheduled.");
const output = process.env.GITHUB_OUTPUT;
if (!output) throw new Error("Missing workflow output destination.");
await appendFile(output, `kind=${kind}\n`);
