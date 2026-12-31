import { findPackageJSON } from "node:module";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { runDoctor } from "../application/doctor.ts";
import { planRelease } from "../application/plan-release.ts";
import { proposeRelease } from "../application/propose-release.ts";
import { proposeHostedRelease } from "../application/proposal-lifecycle.ts";
import { publishPreparedRelease } from "../application/publish-release.ts";
import { makeBlocker } from "../domain/doctor/model.ts";
import { parseUniqueJson } from "../domain/config/unique-json.ts";
import { parseReleasePublicationInput } from "../domain/release/publication-parser.ts";
import type { ReleasePublicationInput } from "../domain/release/publication.ts";
import type { Clock } from "../ports/doctor.ts";
import type { ReleasePlanPorts } from "../ports/release-plan.ts";
import type { ProposalLifecyclePort } from "../ports/lifecycle.ts";
import type {
  ReleasePublicationAuthorityPort,
  ReleasePublicationGitPort,
  ReleasePublicationPort,
} from "../ports/publication.ts";
import {
  type DoctorOptions,
  type PlanOptions,
  type ProposeOptions,
  parseDoctorArguments,
  parsePlanArguments,
  parseProposeArguments,
  parsePublishArguments,
  safeCliToken,
} from "./arguments.ts";
import {
  configuredRepository,
  createDoctorPorts,
  createLivePlanPorts,
  createPlanPorts,
  createProposalLifecyclePorts,
  createPublicationUseCasePorts,
  createProposalPorts,
} from "./compose.ts";
import {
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
  doctor    Inspect local and Source release readiness without writing
  plan      Compute a read-only deterministic release plan from captured or live evidence
  propose   Generate an exact tree or reconcile an immutable hosted proposal
  publish   Verify an exact landing and reconcile tag/release publication

Options:
  --help    Show this help
  --version Show the package version
`;

const doctorHelp = `Usage:
  release-log doctor [options]

Checks provider capabilities, branch and tag policy, write scope, CI identity,
pinned source reachability, baseline, manifests and registry readiness. It is
read-only and never mutates Git, Source or the registry.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact Source repository to inspect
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
  --repository <owner/name>  Exact Source repository to inspect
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
  --repository <owner/name>  Exact Source repository to inspect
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
  --repository <owner/name>  Exact Source repository to inspect
  --evidence <path>      Captured release-plan evidence JSON (required)
  --input <path>         Immutable proposal and native landing evidence JSON (required)
  --enable-writes        Explicit protected authorization for tag/release writes
  --json                 Print the versioned machine-readable result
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
  readonly publicationInput?: ReleasePublicationInput;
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
    runtime.stderr(`version: ${safeCliToken(message)}\n`);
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
  if (!validRepository(repository)) {
    runtime.stderr("Repository must be an exact owner/name value.\n");
    return undefined;
  }
  return repository;
}

function validRepository(repository: string): boolean {
  return repositoryPattern.test(repository) && !/[\r\n]/u.test(repository);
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
    } else runtime.stderr(`doctor: ${safeCliToken(message)}\n`);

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

async function runPlanCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = readCommand(parsePlanArguments(args), planHelp, runtime);
  if (!parsed.ok) return parsed.code;
  const environment = runtime.env ?? process.env;
  const { root, repository } = commandLocation(parsed.options, environment, runtime);
  if (repository === undefined) return 1;
  const evidence = selectEvidence(parsed.options, runtime);
  if (!evidence) return 1;
  let ports: ReleasePlanPorts;
  if (evidence.live) {
    ports = createLivePlanPorts(root, repository, environment, {
      ...(runtime.fetch === undefined ? {} : { fetch: runtime.fetch }),
      ...(runtime.clock === undefined ? {} : { clock: runtime.clock }),
    });
  } else {
    ports = createPlanPorts(root, repository, resolve(root, evidence.path));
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
    runtime.stderr(`plan: ${safeCliToken(message)}\n`);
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

async function runProposeCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = readCommand(parseProposeArguments(args), proposeHelp, runtime);
  if (!parsed.ok) return parsed.code;
  if (!validProposalMode(parsed.options, runtime)) return 1;
  const environment = runtime.env ?? process.env;
  const { root, repository } = commandLocation(parsed.options, environment, runtime);
  if (repository === undefined) return 1;
  if (!validProposalPaths(parsed.options, runtime)) return 1;

  const evidencePath = resolve(root, parsed.options.evidence);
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
    runtime.stderr(`propose: ${safeCliToken(message)}\n`);
    return 1;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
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

async function runPublishCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = readCommand(parsePublishArguments(args), publishHelp, runtime);
  if (!parsed.ok) return parsed.code;
  const environment = runtime.env ?? process.env;
  const { repository, root } = commandLocation(parsed.options, environment, runtime);
  if (repository === undefined) return 1;
  if (parsed.options.evidence === undefined) {
    runtime.stderr("Evidence is required (use --evidence <path>).\n");
    return 1;
  }
  if (parsed.options.input === undefined) {
    runtime.stderr("Input is required (use --input <path>).\n");
    return 1;
  }

  const evidencePath = resolve(root, parsed.options.evidence);
  const inputPath = resolve(root, parsed.options.input);
  const input = await publicationInput(inputPath, runtime);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);
  try {
    const result = await publishPreparedRelease(
      createPublicationUseCasePorts(root, repository, evidencePath, environment, {
        signal: controller.signal,
        publication: runtime.publication,
        publicationGit: runtime.publicationGit,
        authority: runtime.publicationAuthority,
      }),
      input,
      parsed.options.enableWrites,
    );
    if (parsed.options.json) runtime.stdout(`${JSON.stringify(result, null, 2)}\n`);
    else runtime.stdout(renderHumanPublication(result));
    return result.status === "blocked" ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`publish: ${safeCliToken(message)}\n`);
    return 1;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
  }
}

export async function runCli(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const command = args[0];
  if (command === undefined || command === "--help" || command === "-h") {
    runtime.stdout(topLevelHelp);
    return 0;
  }
  if (command === "--version") return printVersion(runtime);
  if (command === "doctor") return runDoctorCommand(args.slice(1), runtime);
  if (command === "plan") return runPlanCommand(args.slice(1), runtime);
  if (command === "propose") return runProposeCommand(args.slice(1), runtime);
  if (command === "publish") return runPublishCommand(args.slice(1), runtime);
  runtime.stderr(`Unknown command: ${safeCliToken(command)}\n`);
  return 1;
}
