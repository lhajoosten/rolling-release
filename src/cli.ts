#!/usr/bin/env node
import { findPackageJSON } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runBackfill } from "./controller/backfill.ts";
import { previewSource, sourceBlocker } from "./source/preview.ts";
import {
  planFromSource,
  sourceCheckoutOrigin,
  sourcePullNumbers,
  sourceRefs,
  verifySourceLanding,
} from "./source/lifecycle.ts";
import { publishSourceFromProtectedJob } from "./source/publish.ts";
import { createNativeProposal, createPilotProposal } from "./source/proposal.ts";
import { SourceReader, selfRepository, sourceNumber } from "./source/remote.ts";
import {
  requireSourceJob,
  requireSourceMainRule,
  verifySourceJobRepository,
} from "./source/job-context.ts";
import {
  requirePublishedSourceBoundary,
  selfProposalRef,
  selfPullNumbers,
} from "./source/self-consumer.ts";
import { git } from "./controller/local.ts";
import { propose, finalize, checkProposal } from "./controller/cycle.ts";
import { Remote, repoName, object, sha } from "./controller/remote.ts";

async function printVersion() {
  const path = findPackageJSON(".", import.meta.url);
  if (!path) throw new Error("Package metadata missing");
  const version = object(JSON.parse(await readFile(path, "utf8"))).version;
  if (typeof version !== "string") throw new Error("Package version missing");
  console.log(version);
}

export async function run(
  command: string | undefined,
  readSourceRefs = sourceRefs,
  environment = process.env,
) {
  if (command === "--version") return printVersion();
  if (command === "--help" || !command) {
    console.log(
      "release-log preview | propose | promote | publish | backfill | source-preview | source-check-landing",
    );
    return;
  }
  const root = resolve(environment.ROLLING_RELEASE_ROOT || process.cwd());
  if (await runProtected(command, environment, root, readSourceRefs)) return;

  if (usesSource(command, environment)) {
    return runSource(command, environment, root, readSourceRefs);
  }
  return runGithub(command, root);
}

async function inspectSource(input: SourceCommand) {
  const { command, root, repository, producer, readSourceRefs, environment } = input;

  const { mode, self, write } = sourceMode(command, environment);

  const { origin, job } = await protectedCheckout(input, self, write);

  const remote = sourceReader(repository, environment, mode, self);

  const readRefs = () => readSourceRefs(root, remote, true, origin);
  const pulls = environment.ROLLING_RELEASE_SOURCE_PULLS ?? "";
  if (write && !self)
    return createPilotProposal(root, remote, producer, sourcePullNumbers(pulls), readRefs);
  const refs = await readRefs();
  const inspectLanding = () => {
    return verifySourceLanding(root, remote, refs, {
      producer,
      numbers: sourcePullNumbers(pulls),
      proposal: sourceNumber(environment.ROLLING_RELEASE_SOURCE_PROPOSAL),
      landing: sha(environment.ROLLING_RELEASE_SOURCE_LANDING),
      bot: environment.ROLLING_RELEASE_SOURCE_BOT ?? "",
    });
  };
  if (command === "source-check-landing") return inspectLanding();

  const inspectMain = async () => {
    const source = sha(refs.get("refs/heads/main"));
    if ((await git(root, "rev-parse", "HEAD")).trim() !== source)
      throw new Error("Source main differs from the preview checkout");
    if (self) await requirePublishedSourceBoundary(root, source, refs, remote);
    const numbers = self
      ? await selfPullNumbers(root, pulls, (path) => remote.selfLandingEvidence(path))
      : sourcePullNumbers(pulls);
    if (!self) return planFromSource(root, remote, producer, source, numbers);
    const proposalRef = await selfProposalRef(root, remote, refs, source);
    if (write)
      return writeNative(
        input,
        { job, origin },
        remote,
        { source, numbers, status: proposalRef.status },
        readRefs,
      );

    return { ...(await planFromSource(root, remote, producer, source, numbers)), proposalRef };
  };
  return inspectMain();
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
async function runSource(
  command: string,
  environment: NodeJS.ProcessEnv,
  root: string,
  readSourceRefs: typeof sourceRefs,
) {
  const proposal =
    command === "source-propose" &&
    ["disposable-pilot", "self-consumer"].includes(environment.ROLLING_RELEASE_SOURCE_MODE ?? "") &&
    environment.ROLLING_RELEASE_SOURCE_CREATE_PROPOSAL === "true";
  if (!proposal && !["source-preview", "preview", "source-check-landing"].includes(command))
    throw new Error(sourceBlocker);
  const repository = repoName(environment.ROLLING_RELEASE_SOURCE_REPOSITORY);
  const producer = sha(environment.ROLLING_RELEASE_PRODUCER_SHA);
  const path = environment.ROLLING_RELEASE_SOURCE_EVIDENCE;
  const result =
    !proposal && command !== "source-check-landing" && path
      ? await previewSource(root, repository, producer, JSON.parse(await readFile(path, "utf8")))
      : await inspectSource({ command, root, repository, producer, readSourceRefs, environment });
  console.log(
    JSON.stringify(result, (key, value: unknown) =>
      key === "files" && value instanceof Map ? undefined : value,
    ),
  );
  return;
}
async function runProtected(
  command: string,
  environment: NodeJS.ProcessEnv,
  root: string,
  readSourceRefs: typeof sourceRefs,
) {
  if (
    (command === "source-protected-publish" || command === "source-protected-preflight") &&
    environment.ROLLING_RELEASE_SOURCE_PROTECTED_JOB === "true"
  ) {
    console.log(
      JSON.stringify(
        await publishSourceFromProtectedJob(
          root,
          environment,
          command === "source-protected-preflight",
          readSourceRefs,
        ),
      ),
    );
    return true;
  }
  return false;
}
async function protectedCheckout(input: SourceCommand, self: boolean, write: boolean) {
  const { root, repository, producer, environment } = input;
  let origin: string | undefined;
  let job: ReturnType<typeof requireSourceJob> | undefined;
  if (self) {
    if (repository !== selfRepository)
      throw new Error("Source self-consumer requires the exact provider repository");
    const checkout = (await git(root, "rev-parse", "HEAD")).trim();
    if (write) {
      job = requireSourceJob(environment, checkout);
      if (job.repository !== repository || producer !== checkout)
        throw new Error("Source proposal requires the protected self-consumer checkout");
      verifySourceJobRepository(await job.read(""), repository);
      await requireSourceMainRule(job);
    }
    if (environment.TSS_REPO === repository && environment.TANSTACK_SOURCE_SHA === checkout)
      origin = await sourceCheckoutOrigin(root, repository);
  }
  return { origin, job };
}
function sourceReader(
  repository: string,
  environment: NodeJS.ProcessEnv,
  mode: string,
  self: boolean,
) {
  const remote = new SourceReader(
    repository,
    environment.ROLLING_RELEASE_SOURCE_INSTALLATION ?? "",
    environment.ROLLING_RELEASE_SOURCE_APP_SECRET ?? "",
    mode === "disposable-pilot"
      ? {
          disposablePilot: {
            repository: environment.ROLLING_RELEASE_SOURCE_PILOT_REPOSITORY ?? "",
            installation: environment.ROLLING_RELEASE_SOURCE_PILOT_INSTALLATION ?? "",
            pickedRepositories: environment.ROLLING_RELEASE_SOURCE_PICKED_REPOSITORIES,
          },
        }
      : self
        ? { selfConsumer: true }
        : {},
  );
  return remote;
}
async function writeNative(
  input: SourceCommand,
  context: Awaited<ReturnType<typeof protectedCheckout>>,
  remote: SourceReader,
  selection: { source: string; numbers: readonly number[]; status: string },
  readRefs: () => Promise<ReadonlyMap<string, string>>,
) {
  const { root } = input;
  const { job, origin } = context;
  const { source, numbers, status } = selection;

  if (status === "retired")
    throw new Error(
      "The landed GitHub bot release/next still exists. An owner must retire that exact ref first.",
    );
  if (!job || !origin) throw new Error("Source proposal requires the native protected checkout");
  return createNativeProposal({ root, remote, job, source, numbers, readRefs, origin });
}
type SourceCommand = {
  command: string;
  root: string;
  repository: string;
  producer: string;
  readSourceRefs: typeof sourceRefs;
  environment: NodeJS.ProcessEnv;
};
async function runGithub(command: string, root: string) {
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
function usesSource(command: string, environment: NodeJS.ProcessEnv) {
  return (
    command.startsWith("source-") ||
    environment.ROLLING_RELEASE_PROVIDER === "source" ||
    environment.ROLLING_RELEASE_SOURCE_MODE !== undefined
  );
}
function sourceMode(command: string, environment: NodeJS.ProcessEnv) {
  const mode = environment.ROLLING_RELEASE_SOURCE_MODE ?? "read-only";
  const self = mode === "self-consumer";
  const write = command === "source-propose";
  if (mode !== "read-only" && mode !== "disposable-pilot" && !self)
    throw new Error("Unknown Source installation mode");
  return { mode, self, write };
}
