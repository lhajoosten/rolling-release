import { makeProposalLifecycleBlocker } from "../domain/proposal/lifecycle.ts";
import { makeReleasePublicationBlocker } from "../domain/release/publication.ts";
import { makeImagePublicationBlocker } from "../domain/image/publication.ts";
import { repositoryIdentity } from "../domain/release-plan/identity.ts";
import { captureOriginals } from "../adapters/source/originals.ts";
import { createSourceForgePort } from "../adapters/source/forge.ts";
import { operatorStatus } from "./status.ts";
import type { MigrateOptions, PublishOptions } from "./arguments.ts";
import { findPackageJSON } from "node:module";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { runDoctor } from "../application/doctor.ts";
import { collectMigration } from "../application/migration.ts";
import { planRelease } from "../application/plan-release.ts";
import { proposeRelease } from "../application/propose-release.ts";
import { proposeHostedRelease } from "../application/proposal-lifecycle.ts";
import { publishPreparedImage } from "../application/publish-image.ts";
import { publishPreparedRelease } from "../application/publish-release.ts";
import { makeBlocker } from "../domain/doctor/model.ts";
import { parseUniqueJson } from "../domain/config/unique-json.ts";
import { parseReleasePublicationInput } from "../domain/release/publication-parser.ts";
import { parseReleasePlanEvidence } from "../domain/release-plan/evidence.ts";
import type { ReleasePlanProvider } from "../domain/release-plan/model.ts";
import type { ImagePublicationResult } from "../domain/image/publication.ts";
import type { MigrationReport } from "../domain/migration/model.ts";
import {
  qualifyCapturedConsumers,
  type ConsumerCollection,
} from "../domain/migration/consumers.ts";
import type { ReleaseProposalResult } from "../domain/proposal/model.ts";
import type { ReleasePublicationInput } from "../domain/release/publication.ts";
import type { Clock } from "../ports/doctor.ts";
import type { ImagePublicationPort } from "../ports/image.ts";
import type { ReleasePlanPorts } from "../ports/release-plan.ts";
import type { ProposalLifecyclePort } from "../ports/lifecycle.ts";
import type {
  ReleasePublicationAuthorityPort,
  ReleasePublicationGitPort,
  ReleasePublicationPort,
  ReleasePublicationProviderPorts,
} from "../ports/publication.ts";
import {
  type DoctorOptions,
  type PlanOptions,
  type ProposeOptions,
  parseDoctorArguments,
  parseImageArguments,
  parseMigrateArguments,
  parsePlanArguments,
  parseProposeArguments,
  parsePublishArguments,
  redactArgument,
} from "./arguments.ts";
import {
  configuredProvider,
  configuredRepository,
  createDoctorPorts,
  createImageUseCasePorts,
  createLivePlanPorts,
  createMigrationPorts,
  createPlanPorts,
  createProposalLifecyclePorts,
  createPublicationUseCasePorts,
  createProposalPorts,
} from "./compose.ts";
import {
  renderHumanImage,
  renderHumanLifecycleProposal,
  renderHumanPublication,
  renderHumanProposal,
  renderHumanReport,
  renderHumanPlan,
} from "./format.ts";

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

const topLevelHelp = `Rolling Release V2

Usage:
  release-log <command> [options]

Commands:
  capture-source <owner/repo> <pr> <base-oid> <head-oid>  Emit private pre-merge evidence
  doctor    Inspect local and Source release readiness without writing
  plan      Compute a read-only deterministic release plan from captured or live evidence
  propose   Generate an exact tree or reconcile an immutable hosted proposal
  publish   Verify an exact landing and reconcile tag/release publication
  image     Reconcile the optional image archive, registry and runtime stages
  migrate   Inspect legacy adoption and historical migration without writing

Options:
  --help    Show this help
  --version Show the package version
  --status-json  Use as the final option for a compact, redacted, versioned result
`;

const doctorHelp = `Usage:
  release-log doctor [options]

Checks provider capabilities, branch and tag policy, write scope, CI identity,
pinned source reachability, baseline, manifests and registry readiness. It is
read-only and never mutates Git, Source or the registry.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact provider repository to inspect
  --json                 Print the versioned machine-readable report
  --help                 Show this help
`;

const planHelp = `Usage:
  release-log plan [options]

Computes a read-only deterministic release plan from captured typed evidence or
a bounded live Source read and the exact local Git history. It never mutates Git,
Source or a registry.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact provider repository to inspect
  --evidence <path>      Captured release-plan evidence JSON (required without --live)
  --live                 Collect Source evidence read-only; never use writer credentials
  --json                 Print the versioned machine-readable plan
  --help                 Show this help
`;

const proposeHelp = `Usage:
  release-log propose [options]

Verifies the captured plan and generates an exact proposal tree in an isolated
temporary Git checkout. The output directory must not exist. No Git refs, Source
refs, tags, releases, or registry state are written.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact provider repository to inspect
  --evidence <path>      Captured release-plan evidence JSON (required)
  --output <path>        New directory for local generation (required without --write)
  --write                Reconcile a hosted immutable proposal; no local output is published
  --enable-writes        Explicit protected authorization required with --write
  --json                 Print the versioned machine-readable manifest
  --help                 Show this help
`;

const publishHelp = `Usage:
  release-log publish [options]

Reconstructs the immutable proposal, verifies the exact human landing, and
reconciles tag and vendor-release publication independently. No artifact is
written unless writes are explicitly enabled and provider guarantees are qualified.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact provider repository to inspect
  --evidence <path>      Captured release-plan evidence JSON (required)
  --input <path>         Immutable proposal and native landing evidence JSON (required)
  --enable-writes        Explicit protected authorization for tag/release writes
  --json                 Print the versioned machine-readable result
  --help                 Show this help
`;

const imageHelp = `Usage:
  release-log image [options]

Uses the reviewed plan configuration and an exact M5 release record to reconcile
archive, registry and pulled-runtime stages independently. No image operation is
performed when publishImage is false or a required guarantee is unproven.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact provider repository to inspect
  --evidence <path>      Captured release-plan evidence JSON (required)
  --input <path>         Immutable M5 release record and image build input JSON
  --enable-writes        Explicit protected authorization for registry writes
  --json                 Print the versioned machine-readable result
  --help                 Show this help
`;

const migrateHelp = `Usage:
  release-log migrate --dry-run [options]

Inspect legacy proposal adoption and historical migration without writing.
A reviewed mapping or exclusive start SHA is required for untagged history.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact provider repository to inspect
  --start-sha <oid>      Reviewed exclusive starting commit
  --mapping <path>       Reviewed legacy landing-map JSON
  --observation <path>   Captured legacy proposal observation JSON
  --consumers <path>     Captured consumer pin/lock qualification JSON
  --proposal <number>    Native legacy proposal number
  --dry-run              Required; performs no mutations
  --json                 Print the versioned machine-readable report
  --help                 Show this help
`;

export interface CliRuntime {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly clock?: Clock;
  readonly lifecycle?: ProposalLifecyclePort;
  readonly publication?: ReleasePublicationPort;
  readonly publicationGit?: ReleasePublicationGitPort;
  readonly publicationAuthority?: ReleasePublicationAuthorityPort;
  /** Native ADO ports are accepted only as a complete provider-specific bundle. */
  readonly adoPublication?: ReleasePublicationProviderPorts;
  readonly publicationInput?: ReleasePublicationInput;
  readonly image?: ImagePublicationPort;
  readonly imageRelease?: ReleasePublicationPort;
  readonly imageSourceGit?: ReleasePublicationGitPort;
  readonly imageInput?: unknown;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

function packageVersion(raw: unknown): string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new Error("Package metadata invalid");
  const version = Object.fromEntries(Object.entries(raw)).version;
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(version)
  )
    throw new Error("Package version missing");
  return version;
}

async function printVersion(runtime: CliRuntime): Promise<number> {
  try {
    const path = findPackageJSON(".", import.meta.url);
    if (!path) throw new Error("Package metadata missing");
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    runtime.stdout(`${packageVersion(raw)}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`version: ${redactArgument(message)}\n`);
    return 1;
  }
}

function commandLocation(
  options: DoctorOptions,
  environment: NodeJS.ProcessEnv,
  runtime: CliRuntime,
) {
  const root = resolve(runtime.cwd ?? process.cwd(), options.root ?? ".");
  return { root, repository: commandRepository(options, environment, runtime) };
}

function commandRepository(
  options: DoctorOptions,
  environment: NodeJS.ProcessEnv,
  runtime: CliRuntime,
): string | undefined {
  const repository = configuredRepository(options.repository, environment);
  if (repository === undefined) {
    runtime.stderr("Repository is required (use --repository owner/name or set TSS_REPO).\n");
    return undefined;
  }
  if (!repositoryIdentity(repository, configuredProvider(environment) ?? "source")) {
    runtime.stderr(
      configuredProvider(environment) === "ado"
        ? "Azure Repos requires organization/project/repository.\n"
        : "Repository must be an exact owner/name value.\n",
    );
    return undefined;
  }
  return repository;
}

function validRepository(repository: string): boolean {
  return repositoryPattern.test(repository) && !/[\r\n]/u.test(repository);
}

function checkedProvider(environment: NodeJS.ProcessEnv, runtime: CliRuntime) {
  const provider = configuredProvider(environment);
  if (!provider) runtime.stderr("Select a supported provider for this command.\n");
  return provider;
}

async function capturedEvidenceProvider(
  path: string,
): Promise<{ readonly ok: true; readonly provider: ReleasePlanProvider } | { readonly ok: false }> {
  try {
    const evidence = parseReleasePlanEvidence(await parseUniqueJson(await readFile(path, "utf8")));
    return { ok: true, provider: evidence.provider };
  } catch {
    return { ok: false };
  }
}

async function emitDoctorReport(
  root: string,
  repository: string,
  environment: NodeJS.ProcessEnv,
  json: boolean,
  runtime: CliRuntime,
): Promise<number> {
  try {
    const report = await runDoctor(createDoctorPorts(root, repository, environment));
    runtime.stdout(json ? `${JSON.stringify(report, null, 2)}\n` : renderHumanReport(report));
    return report.ok ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    if (json) {
      const blocker = makeBlocker("WORKSPACE_EVIDENCE_INVALID");
      runtime.stdout(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            command: "doctor",
            mode: "read-only",
            ok: false,
            repository,
            blockers: [blocker],
          },
          null,
          2,
        )}\n`,
      );
    } else runtime.stderr(`doctor: ${redactArgument(message)}\n`);

    return 1;
  }
}

function readCommand<T extends DoctorOptions>(
  parsed:
    | { readonly ok: true; readonly options: T }
    | { readonly ok: false; readonly error: string },
  help: string,
  runtime: CliRuntime,
) {
  if (!parsed.ok) {
    runtime.stderr(`${parsed.error}\n`);
    return { ok: false, code: 1 } as const;
  }
  if (parsed.options.help) {
    runtime.stdout(help);
    return { ok: false, code: 0 } as const;
  }
  return parsed;
}

async function runDoctorCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = readCommand(parseDoctorArguments(args), doctorHelp, runtime);
  if (!parsed.ok) return parsed.code;
  return runDoctorAt(parsed.options, runtime);
}

function runDoctorAt(options: DoctorOptions, runtime: CliRuntime): Promise<number> | number {
  const environment = runtime.env ?? process.env;
  if (configuredProvider(environment) === null || configuredProvider(environment) === "ado") {
    runtime.stderr("Select a supported provider for this command.\n");
    return 1;
  }
  const { root, repository } = commandLocation(options, environment, runtime);
  if (repository === undefined) return 1;
  return emitDoctorReport(root, repository, environment, options.json, runtime);
}

function selectEvidence(options: PlanOptions, runtime: CliRuntime) {
  if (options.live && options.evidence !== undefined) {
    runtime.stderr("--live and --evidence are mutually exclusive.\n");
    return undefined;
  }
  if (options.live) return { live: true } as const;
  if (options.evidence === undefined) {
    runtime.stderr("Evidence is required (use --evidence <path> or --live).\n");
    return undefined;
  }
  return { live: false, path: options.evidence } as const;
}

function validAzureSettings(environment: NodeJS.ProcessEnv, runtime: CliRuntime) {
  if (
    ![
      environment.ROLLING_RELEASE_AZURE_PROJECT_ID,
      environment.ROLLING_RELEASE_AZURE_REPOSITORY_ID,
    ].every((x) => x && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(x))
  ) {
    runtime.stderr(
      "Azure Repos requires exact ROLLING_RELEASE_AZURE_PROJECT_ID and ROLLING_RELEASE_AZURE_REPOSITORY_ID.\n",
    );
    return false;
  }
  return true;
}

function planOverrides(runtime: CliRuntime) {
  return {
    ...(runtime.fetch === undefined ? {} : { fetch: runtime.fetch }),
    ...(runtime.clock === undefined ? {} : { clock: runtime.clock }),
  };
}

async function runPlanCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = readCommand(parsePlanArguments(args), planHelp, runtime);
  if (!parsed.ok) return parsed.code;
  const environment = runtime.env ?? process.env;
  const provider = checkedProvider(environment, runtime);
  if (!provider) return 1;
  const { root, repository } = commandLocation(parsed.options, environment, runtime);
  if (repository === undefined) return 1;
  const evidence = selectEvidence(parsed.options, runtime);
  if (!evidence) return 1;
  let ports: ReleasePlanPorts;
  if (evidence.live) {
    if (provider === "ado" && !validAzureSettings(environment, runtime)) return 1;
    ports = createLivePlanPorts(root, repository, environment, {
      provider,
      ...planOverrides(runtime),
    });
  } else {
    ports = createPlanPorts(root, repository, resolve(root, evidence.path), environment);
  }
  return emitPlan(ports, parsed.options.json, runtime);
}

async function emitPlan(
  ports: ReleasePlanPorts,
  json: boolean,
  runtime: CliRuntime,
): Promise<number> {
  try {
    const plan = await planRelease(ports);
    runtime.stdout(json ? `${JSON.stringify(plan, null, 2)}\n` : renderHumanPlan(plan));
    return plan.status === "blocked" ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`plan: ${redactArgument(message)}\n`);
    return 1;
  }
}

function outputPath(root: string, output = ""): string {
  return isAbsolute(output) ? output : root + sep + output;
}

interface ProposalContext {
  readonly root: string;
  readonly repository: string;
  readonly evidencePath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly output: string;
  readonly signal: AbortSignal;
}

async function generateProposal(
  context: ProposalContext,
  options: ProposeOptions,
  runtime: CliRuntime,
): Promise<number> {
  const { root, repository, evidencePath, environment, output, signal } = context;
  if (options.write) {
    const proposal = await proposeHostedRelease(
      createProposalLifecyclePorts(root, repository, evidencePath, environment, {
        signal,
        lifecycle: runtime.lifecycle,
      }),
      options.enableWrites,
    );
    if (options.json) runtime.stdout(`${JSON.stringify(proposal, null, 2)}\n`);
    else runtime.stdout(renderHumanLifecycleProposal(proposal));
    return proposal.status === "blocked" ? 1 : 0;
  }

  const proposal = await proposeRelease(
    createProposalPorts(root, repository, evidencePath, environment, signal),
    output,
  );
  if (options.json) runtime.stdout(`${JSON.stringify(proposal, null, 2)}\n`);
  else runtime.stdout(renderHumanProposal(proposal));
  return proposal.status === "blocked" ? 1 : 0;
}

function validProposalPaths(
  options: ProposeOptions,
  runtime: CliRuntime,
): options is ProposeOptions & { readonly evidence: string } {
  if (options.evidence === undefined) {
    runtime.stderr("Evidence is required (use --evidence <path>).\n");
    return false;
  }
  if (!options.write && options.output === undefined) {
    runtime.stderr("Output is required (use --output <path>).\n");
    return false;
  }

  return true;
}

function validProposalMode(options: ProposeOptions, runtime: CliRuntime): boolean {
  if (options.enableWrites && !options.write) {
    runtime.stderr("--enable-writes requires --write.\n");
    return false;
  }
  if (options.write && options.output !== undefined) {
    runtime.stderr("--output is only valid for local generation; hosted writes use --write.\n");
    return false;
  }

  return true;
}

async function proposalLocation(
  options: ProposeOptions,
  environment: NodeJS.ProcessEnv,
  runtime: CliRuntime,
) {
  const provider = checkedProvider(environment, runtime);
  if (!provider) return null;
  const { root, repository } = commandLocation(options, environment, runtime);
  if (repository === undefined) return null;
  if (!validProposalPaths(options, runtime)) return null;

  const evidencePath = resolve(root, options.evidence);
  if (options.write) {
    const captured = await capturedEvidenceProvider(evidencePath);
    if (!captured.ok) {
      runtime.stderr("Evidence is invalid; hosted proposal writes are blocked.\n");
      return null;
    }
    if (!writerSupported(provider, captured.provider, "propose", options.json, runtime))
      return null;
  }
  return { root, repository, evidencePath };
}

async function runProposeCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = readCommand(parseProposeArguments(args), proposeHelp, runtime);
  if (!parsed.ok) return parsed.code;
  if (!validProposalMode(parsed.options, runtime)) return 1;
  const environment = runtime.env ?? process.env;
  const proposal = await proposalLocation(parsed.options, environment, runtime);
  if (!proposal) return 1;
  const { root, repository, evidencePath } = proposal;
  // Retain raw components until the adapter has checked for traversal.
  const output = outputPath(root, parsed.options.output);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);
  try {
    return await generateProposal(
      { root, repository, evidencePath, environment, output, signal: controller.signal },
      parsed.options,
      runtime,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`propose: ${redactArgument(message)}\n`);
    return 1;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
  }
}

function publicationContext(
  options: PublishOptions,
  environment: NodeJS.ProcessEnv,
  runtime: CliRuntime,
) {
  const { repository, root } = commandLocation(options, environment, runtime);
  if (repository === undefined) return null;
  if (options.evidence === undefined) {
    runtime.stderr("Evidence is required (use --evidence <path>).\n");
    return null;
  }
  if (options.input === undefined) {
    runtime.stderr("Input is required (use --input <path>).\n");
    return null;
  }

  const evidencePath = resolve(root, options.evidence);
  const inputPath = resolve(root, options.input);
  return { repository, root, evidencePath, inputPath };
}

async function readImageInput(inputPath: string): Promise<unknown> {
  try {
    return parseUniqueJson(await readFile(inputPath, "utf8"));
  } catch {
    return null;
  }
}

async function publicationInput(inputPath: string, runtime: CliRuntime) {
  let input: ReleasePublicationInput | null = runtime.publicationInput ?? null;
  if (input === null) {
    try {
      const raw = parseUniqueJson(await readFile(inputPath, "utf8"));
      input = parseReleasePublicationInput(raw);
    } catch {
      input = null;
    }
  }

  return input;
}

// A protected ref alone cannot make PR creation conditional on a particular main OID.
// Keep this decision ahead of writer credentials, publication inputs and all mutation ports.
const unsupportedWriters = {
  github: {
    propose:
      "GitHub draft creation has no atomic expected-base condition. Immutable refs alone do not qualify the writer.",
    publish:
      "GitHub release publication requires independent proof of the protected human merge and immutable tag ownership.",
    image:
      "GitHub image publication requires a verified release and a qualified immutable registry.",
  },
  ado: {
    propose:
      "Azure Repos ref updates check oldObjectId, but draft creation cannot make an atomic claim on that main revision.",
    publish:
      "Azure Repos has no qualified immutable release receipt. A Git tag or successful pipeline is insufficient.",
    image:
      "Azure Repos image publication requires an independently verified release receipt and a qualified immutable registry.",
  },
} as const;

function azureWriterReady(runtime: CliRuntime) {
  return (
    runtime.adoPublication !== undefined &&
    runtime.adoPublication.publication.capabilities.createTag &&
    runtime.adoPublication.publication.capabilities.publishRelease &&
    runtime.adoPublication.publication.capabilities.immutableTags &&
    runtime.adoPublication.publication.capabilities.consistentReads &&
    runtime.adoPublication.publication.capabilities.humanMerge
  );
}
function writerSupported(
  provider: ReleasePlanProvider,
  captured: ReleasePlanProvider,
  stage: "propose" | "publish" | "image",
  json: boolean,
  runtime: CliRuntime,
): boolean {
  if (provider !== captured) {
    runtime.stderr(
      "Hosted writes are unsupported when the selected provider and evidence disagree.\n",
    );
    return false;
  }
  if (provider === "source") return true;
  if (provider === "ado" && stage === "publish" && azureWriterReady(runtime)) return true;
  const detail = unsupportedWriters[provider][stage];
  if (!json) runtime.stderr("Hosted operation unsupported. " + detail + "\n");
  else {
    const blocker =
      stage === "propose"
        ? makeProposalLifecycleBlocker("PROPOSAL_WRITE_UNSUPPORTED", { detail })
        : stage === "publish"
          ? makeReleasePublicationBlocker("PUBLICATION_UNSUPPORTED", { detail })
          : makeImagePublicationBlocker("IMAGE_UNSUPPORTED", { detail });
    runtime.stdout(JSON.stringify({ status: "blocked", blockers: [blocker] }, null, 2) + "\n");
  }
  return false;
}

async function readPublicationCommand(
  args: readonly string[],
  runtime: CliRuntime,
  stage: "publish" | "image",
) {
  const parsed =
    stage === "publish"
      ? readCommand(parsePublishArguments(args), publishHelp, runtime)
      : readCommand(parseImageArguments(args), imageHelp, runtime);
  if (!parsed.ok) return parsed;
  const environment = runtime.env ?? process.env;
  const provider = checkedProvider(environment, runtime);
  if (!provider) return { ok: false, code: 1 } as const;
  const context = publicationContext(parsed.options, environment, runtime);
  if (!context) return { ok: false, code: 1 } as const;
  const captured = await capturedEvidenceProvider(context.evidencePath);
  if (!captured.ok) {
    runtime.stderr(
      stage === "publish"
        ? "Evidence is invalid; hosted publication is blocked.\n"
        : "Evidence is invalid; hosted image publication is blocked.\n",
    );
    return { ok: false, code: 1 } as const;
  }
  if (!writerSupported(provider, captured.provider, stage, parsed.options.json, runtime))
    return { ok: false, code: 1 } as const;
  return { ok: true, options: parsed.options, environment, context, provider } as const;
}

async function runPublishCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const command = await readPublicationCommand(args, runtime, "publish");
  if (!command.ok) return command.code;
  const {
    context: { repository, root, evidencePath, inputPath },
    options,
    environment,
    provider,
  } = command;
  const input = await publicationInput(inputPath, runtime);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);
  try {
    const result = await publishPreparedRelease(
      createPublicationUseCasePorts(root, repository, evidencePath, environment, {
        signal: controller.signal,
        provider,
        publication: runtime.publication,
        publicationGit: runtime.publicationGit,
        authority: runtime.publicationAuthority,
        adoPublication: runtime.adoPublication,
      }),
      input,
      options.enableWrites,
    );
    if (options.json) runtime.stdout(`${JSON.stringify(result, null, 2)}\n`);
    else runtime.stdout(renderHumanPublication(result));
    return result.status === "blocked" ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`publish: ${redactArgument(message)}\n`);
    return 1;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
  }
}

async function runImageCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const command = await readPublicationCommand(args, runtime, "image");
  if (!command.ok) return command.code;
  const {
    context: { repository, root, evidencePath, inputPath },
    options,
    environment,
  } = command;
  const input = runtime.imageInput ?? (await readImageInput(inputPath));
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);
  try {
    const result: ReleaseProposalResult | ImagePublicationResult = await publishPreparedImage(
      createImageUseCasePorts(root, repository, evidencePath, environment, {
        signal: controller.signal,
        image: runtime.image,
        release: runtime.imageRelease,
        sourceGit: runtime.imageSourceGit,
      }),
      input,
      options.enableWrites,
    );
    if (options.json) runtime.stdout(`${JSON.stringify(result, null, 2)}\n`);
    else runtime.stdout(renderHumanImage(result));
    return result.status === "image-verified" ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`image: ${redactArgument(message)}\n`);
    return 1;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
  }
}

function renderHumanMigration(report: MigrationReport): string {
  const baseline = report.baseline;
  const reference = baseline === null ? "none" : `${baseline.kind}:${baseline.reference}`;
  const blockers =
    report.blockers.length === 0
      ? "none"
      : report.blockers.map((blocker) => blocker.code).join(", ");
  return `Migration: ${report.status}\nRepository: ${report.repository}\nBaseline: ${reference}\nBlockers: ${blockers}\nSafe action: ${report.safeAction}\n`;
}

function renderHumanConsumers(collection: ConsumerCollection): string {
  return collection.consumers
    .map(
      (consumer) =>
        `${consumer.repository}: ${consumer.status}${consumer.blockers.length > 0 ? ` (${consumer.blockers.join(", ")})` : ""}`,
    )
    .join("\n");
}

async function inspectConsumers(root: string, path: string, json: boolean, runtime: CliRuntime) {
  let value: unknown;
  try {
    value = parseUniqueJson(await readFile(resolve(root, path), "utf8"));
  } catch {
    runtime.stderr("Consumers are invalid JSON.\n");
    return 1;
  }
  const collection = qualifyCapturedConsumers(value);
  if (collection === null) {
    runtime.stderr("Consumers are invalid.\n");
    return 1;
  }
  runtime.stdout(
    json ? `${JSON.stringify(collection, null, 2)}\n` : renderHumanConsumers(collection),
  );
  return collection.consumers.every((consumer) => consumer.status === "green") ? 0 : 1;
}

async function readMigrationInputs(options: MigrateOptions, root: string, runtime: CliRuntime) {
  let kind = "Mapping";
  try {
    const mappings =
      options.mapping === undefined
        ? undefined
        : parseUniqueJson(await readFile(resolve(root, options.mapping), "utf8"));
    kind = "Observation";
    const observation =
      options.observation === undefined
        ? undefined
        : parseUniqueJson(await readFile(resolve(root, options.observation), "utf8"));
    return { mappings, observation };
  } catch {
    runtime.stderr(kind + " is invalid JSON.\n");
    return null;
  }
}

function migrationLocation(options: MigrateOptions, runtime: CliRuntime) {
  const environment = runtime.env ?? process.env;
  const provider = configuredProvider(environment);
  if (provider === null || provider === "ado") {
    runtime.stderr("Select a supported provider for this command.\n");
    return null;
  }
  const root = resolve(runtime.cwd ?? process.cwd(), options.root ?? ".");
  const repository = configuredRepository(options.repository, environment, provider);
  if (repository === undefined) {
    runtime.stderr("Repository is required (use --repository owner/name).\n");
    return null;
  }
  if (!repositoryIdentity(repository, configuredProvider(environment) ?? "source")) {
    runtime.stderr(
      configuredProvider(environment) === "ado"
        ? "Azure Repos requires organization/project/repository.\n"
        : "Repository must be an exact owner/name value.\n",
    );
    return null;
  }

  return { root, repository, environment };
}

function readProposalNumber(options: MigrateOptions, runtime: CliRuntime) {
  let proposalNumber: number | undefined;
  if (options.proposal !== undefined) {
    const value = options.proposal;
    if (!/^[1-9]\d*$/u.test(value) || !Number.isSafeInteger(Number(value))) {
      runtime.stderr("Proposal must be a positive integer.\n");
      return null;
    }
    proposalNumber = Number(value);
  }

  return proposalNumber;
}

function migrationPorts(
  { root, repository, environment }: NonNullable<ReturnType<typeof migrationLocation>>,
  options: MigrateOptions,
  runtime: CliRuntime,
  {
    mappings,
    observation,
    proposalNumber,
  }: { mappings: unknown; observation: unknown; proposalNumber: number | undefined },
) {
  return createMigrationPorts(root, repository, environment, {
    ...(options.startSha === undefined ? {} : { startSha: options.startSha }),
    ...(mappings === undefined ? {} : { mappings }),
    ...(observation === undefined ? {} : { observation }),
    ...(proposalNumber === undefined ? {} : { proposalNumber }),
    ...(runtime.fetch === undefined ? {} : { fetch: runtime.fetch }),
  });
}

async function runMigrateCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = readCommand(parseMigrateArguments(args), migrateHelp, runtime);
  if (!parsed.ok) return parsed.code;
  if (!parsed.options.dryRun) {
    runtime.stderr("migrate is read-only; use --dry-run.\n");
    return 1;
  }
  const location = migrationLocation(parsed.options, runtime);
  if (!location) return 1;
  const { root } = location;
  if (parsed.options.consumers !== undefined)
    return inspectConsumers(root, parsed.options.consumers, parsed.options.json, runtime);
  const evidence = await readMigrationInputs(parsed.options, root, runtime);
  if (!evidence) return 1;
  const { mappings, observation } = evidence;
  const proposalNumber = readProposalNumber(parsed.options, runtime);
  if (proposalNumber === null) return 1;
  const ports = migrationPorts(location, parsed.options, runtime, {
    mappings,
    observation,
    proposalNumber,
  });
  return executeMigration(ports, parsed.options.json, runtime);
}

async function executeMigration(
  ports: ReturnType<typeof createMigrationPorts>,
  json: boolean,
  runtime: CliRuntime,
) {
  try {
    const report = await collectMigration(ports);
    runtime.stdout(json ? `${JSON.stringify(report, null, 2)}\n` : renderHumanMigration(report));
    return report.status === "ready" || report.status === "retired" ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`migrate: ${redactArgument(message)}\n`);
    return 1;
  }
}

function captureIdentity(args: readonly string[]) {
  const [repository, number, base, head] = args;
  if (
    args.length !== 4 ||
    !repository ||
    !validRepository(repository) ||
    !number ||
    !/^[1-9][0-9]*$/u.test(number) ||
    !base ||
    !head
  )
    return null;
  return { repository, number: Number(number), base, head };
}

async function captureCommand(args: readonly string[], runtime: CliRuntime) {
  const env = runtime.env ?? process.env;
  const identity = captureIdentity(args);
  if (!identity || configuredProvider(env) !== "source") return 1;
  const { repository } = identity;
  try {
    const forge = createSourceForgePort({
      repository,
      token: env.TSS_READ_TOKEN,
      ...(runtime.fetch ? { fetch: runtime.fetch } : {}),
    });
    const result = await captureOriginals({
      ...identity,
      root: runtime.cwd ?? process.cwd(),
      forge,
      now: () => runtime.clock?.now() ?? new Date(),
    });
    runtime.stdout(JSON.stringify(result) + "\n");
    return 0;
  } catch {
    runtime.stderr(
      "Source capture failed. Check open pull, exact base and checked-out head, complete native and local history.\n",
    );
    return 1;
  }
}

const commands = new Map<string, (args: readonly string[], runtime: CliRuntime) => Promise<number>>(
  [
    ["capture-source", captureCommand],
    ["doctor", runDoctorCommand],
    ["plan", runPlanCommand],
    ["propose", runProposeCommand],
    ["publish", runPublishCommand],
    ["image", runImageCommand],
    ["migrate", runMigrateCommand],
  ],
);

async function dispatch(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const command = args[0];
  if (command === undefined || ["--help", "-h"].includes(command)) {
    runtime.stdout(topLevelHelp);
    return 0;
  }
  if (command === "--version") return printVersion(runtime);
  const handler = commands.get(command);
  if (handler) return handler(args.slice(1), runtime);
  runtime.stderr(`Unknown command: ${redactArgument(command)}\n`);
  return 1;
}

export async function runCli(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const status = args.includes("--status-json");
  let code = 1;
  let value: unknown;
  try {
    if (!status) return await dispatch(args, runtime);
    if (
      args.indexOf("--status-json") === args.length - 1 &&
      !args.some((arg) => ["--json", "--help", "-h", "--version"].includes(arg))
    ) {
      code = await dispatch([...args.slice(0, -1), "--json"], {
        ...runtime,
        stdout: (text) => {
          value = JSON.parse(text);
        },
        stderr: () => {},
      });
    }
  } catch {
    if (!status) {
      runtime.stderr(
        "Invalid configuration or unexpected command failure. Check inputs before retrying.\n",
      );
      return 1;
    }
  }
  runtime.stdout(JSON.stringify(operatorStatus(args[0] ?? "", value, code)) + "\n");
  return code;
}
