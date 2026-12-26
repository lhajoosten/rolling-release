#!/usr/bin/env node
import { findPackageJSON } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runBackfill } from "./controller/backfill.ts";
import { previewSource, sourceBlocker } from "./source/preview.ts";
import { propose, finalize, checkProposal } from "./controller/cycle.ts";
import { Remote, repoName, object } from "./controller/remote.ts";

async function printVersion() {
  const path = findPackageJSON(".", import.meta.url);
  if (!path) throw new Error("Package metadata missing");
  const version = object(JSON.parse(await readFile(path, "utf8"))).version;
  if (typeof version !== "string") throw new Error("Package version missing");
  console.log(version);
}

export async function run(command: string | undefined) {
  if (command === "--version") return printVersion();
  if (command === "--help" || !command) {
    console.log("release-log preview | propose | promote | publish | backfill | source-preview");
    return;
  }
  const root = resolve(process.env.ROLLING_RELEASE_ROOT || process.cwd());
  if (command.startsWith("source-") || process.env.ROLLING_RELEASE_PROVIDER === "source") {
    if (command !== "source-preview" && command !== "preview") throw new Error(sourceBlocker);
    const path = process.env.ROLLING_RELEASE_SOURCE_EVIDENCE;
    if (!path) throw new Error("ROLLING_RELEASE_SOURCE_EVIDENCE is required");
    const result = await previewSource(
      root,
      repoName(process.env.ROLLING_RELEASE_SOURCE_REPOSITORY),
      process.env.ROLLING_RELEASE_PRODUCER_SHA ?? "",
      JSON.parse(await readFile(path, "utf8")),
    );
    console.log(JSON.stringify(result, (key, value: unknown) => (key === "files" && value instanceof Map ? undefined : value)));
    return;
  }
  const repository = repoName(process.env.GITHUB_REPOSITORY);
  if (command === "backfill") {
    await runBackfill(root, repository);
    return;
  }
  const remote = new Remote(
    repository,
    process.env.GITHUB_TOKEN ?? "",
    process.env.ROLLING_RELEASE_BOT ?? "",
  );
  await runReleaseCommand(command, root, remote);
}

async function runReleaseCommand(command: string, root: string, remote: Remote) {
  switch (command) {
    case "preview":
    case "propose":
      return propose(root, remote, command === "preview");
    case "refresh":
      return propose(root, remote, false, true);
    case "check-proposal":
      return checkProposal(root, remote);
    case "promote":
    case "publish":
      return finalize(root, remote, command);
    default:
      throw new Error("Unknown release-log command: " + command);
  }
}
if (import.meta.main)
  run(process.argv[2]).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Release workflow failed");
    process.exitCode = 1;
  });
