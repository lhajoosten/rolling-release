import { execFile } from "node:child_process";
import type { ExecFileOptions } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { object, Remote } from "../controller/remote.ts";
import type { InstallationAuth } from "./authentication.ts";
import type { Merge } from "./webhook.ts";

const execute = promisify(execFile);
type RunProcess = (file: string, args: string[], options: ExecFileOptions) => Promise<unknown>;
const worker = fileURLToPath(new URL("./worker.js", import.meta.url));

export interface RunnerConfig {
  auth: InstallationAuth;
  bot: string;
  producer: string;
  catalog: string;
}

function matchesMerge(pull: Record<string, unknown>, merge: Merge) {
  const base = object(pull.base);
  const repo = object(base.repo);
  return (
    pull.number === merge.pullNumber &&
    pull.merged === true &&
    pull.state === "closed" &&
    pull.merge_commit_sha === merge.landing &&
    base.ref === "main" &&
    repo.id === merge.repositoryId &&
    repo.full_name === merge.repository
  );
}

export async function releaseRoute(remote: Remote, merge: Merge) {
  const [branch, pull] = await Promise.all([
    remote.request("branches/main").then(object),
    remote.request(`pulls/${merge.pullNumber}`).then(object),
  ]);
  if (branch.protected !== true) throw new Error("Release writes require protected main.");
  if (!matchesMerge(pull, merge))
    throw new Error("The webhook does not match the merged pull request.");
  if (!remote.owned(pull, "release/next")) return "propose";
  if (object(pull.merged_by).type !== "User") {
    throw new Error("A maintainer must merge the release proposal.");
  }
  return "release";
}

async function clone(repository: string, path: string, token: string, runProcess: RunProcess) {
  const header = Buffer.from("x-access-token:" + token).toString("base64");
  try {
    await runProcess(
      "git",
      [
        "clone",
        "--quiet",
        "--no-checkout",
        "--branch",
        "main",
        "--single-branch",
        "--",
        `https://github.com/${repository}.git`,
        path,
      ],
      {
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic " + header,
          GIT_CONFIG_KEY_1: "http.followRedirects",
          GIT_CONFIG_VALUE_1: "false",
          GIT_TERMINAL_PROMPT: "0",
        },
        timeout: 120_000,
      },
    );
  } catch (cause) {
    throw new Error("Could not clone protected main with the installation token.", { cause });
  }
}

async function runWorker(
  command: "propose" | "release" | "refresh",
  directory: string,
  merge: Merge,
  config: RunnerConfig,
  token: string,
  runProcess: RunProcess,
) {
  try {
    await runProcess(process.execPath, [worker, command], {
      cwd: join(directory, "source"),
      timeout: 600_000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: join(directory, "event.json"),
        GITHUB_REPOSITORY: merge.repository,
        GITHUB_REPOSITORY_ID: String(merge.repositoryId),
        GITHUB_TOKEN: token,
        ROLLING_RELEASE_BOT: config.bot,
        ROLLING_RELEASE_PRODUCER_SHA: config.producer,
        ROLLING_RELEASE_APP_PRODUCERS: config.catalog,
      },
    });
  } catch (error) {
    const stderr: unknown = error instanceof Error && "stderr" in error ? error.stderr : null;
    const diagnostic =
      typeof stderr === "string" ? stderr.trim().replaceAll(token, "[redacted]") : "";
    throw new Error(diagnostic || `The ${command} worker failed.`, { cause: error });
  }
}

export async function runMerge(
  merge: Merge,
  config: RunnerConfig,
  runProcess: RunProcess = execute,
) {
  const directory = await mkdtemp(join(tmpdir(), "rolling-release-app-"));
  try {
    let route: "propose" | "release" | undefined;
    await config.auth.withToken(merge, "read", "read", async (token) => {
      route = await releaseRoute(new Remote(merge.repository, token, config.bot), merge);
      await clone(merge.repository, join(directory, "source"), token, runProcess);
    });
    if (!route) throw new Error("No authorized release route.");
    await writeFile(
      join(directory, "event.json"),
      JSON.stringify({
        action: "closed",
        pull_request: { number: merge.pullNumber },
      }),
      { mode: 0o600 },
    );

    if (route === "propose") {
      await config.auth.withToken(merge, "write", "write", (token) =>
        runWorker("propose", directory, merge, config, token, runProcess),
      );
      return;
    }
    await config.auth.withToken(merge, "write", "read", (token) =>
      runWorker("release", directory, merge, config, token, runProcess),
    );
    const source = join(directory, "source");
    await rm(source, { recursive: true, force: true });
    await config.auth.withToken(merge, "write", "write", async (token) => {
      await clone(merge.repository, source, token, runProcess);
      await runWorker("refresh", directory, merge, config, token, runProcess);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
