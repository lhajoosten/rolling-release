import { readReleaseConfig } from "../controller/config.ts";
import { finalize, propose } from "../controller/cycle.ts";
import { git } from "../controller/local.ts";
import { Remote } from "../controller/remote.ts";

async function run() {
  const root = process.cwd();
  const remote = new Remote(
    process.env.GITHUB_REPOSITORY ?? "",
    process.env.GITHUB_TOKEN ?? "",
    process.env.ROLLING_RELEASE_BOT ?? "",
  );
  const command = process.argv[2];
  if (command === "release") {
    await finalize(root, remote, "promote", { imagePublication: false });
    await finalize(root, remote, "publish", { imagePublication: false });
    return;
  }
  if (command !== "propose" && command !== "refresh") throw new Error("Unknown release operation.");
  const source = (await git(root, "rev-parse", "HEAD")).trim();
  if ((await readReleaseConfig(root, source)).publishImage !== false) {
    throw new Error("Set publishImage to false to use the GitHub App release workflow.");
  }
  await propose(root, remote, false, command === "refresh");
}

if (import.meta.main) {
  await run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Release operation failed.");
    process.exitCode = 1;
  });
}
