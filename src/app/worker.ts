import { readReleaseConfig } from "../controller/config.ts";
import { finalize, propose } from "../controller/cycle.ts";
import { git } from "../controller/local.ts";
import { Remote } from "../controller/remote.ts";

export async function runReleaseOperation(
  command: string | undefined,
  root: string,
  remote: Remote,
) {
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

async function runFromEnvironment() {
  const remote = new Remote(
    process.env.GITHUB_REPOSITORY ?? "",
    process.env.GITHUB_TOKEN ?? "",
    process.env.ROLLING_RELEASE_BOT ?? "",
  );
  await runReleaseOperation(process.argv[2], process.cwd(), remote);
}

if (import.meta.main) {
  await runFromEnvironment().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Release operation failed.");
    process.exitCode = 1;
  });
}
