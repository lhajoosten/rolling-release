import { findPackageJSON } from "node:module";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { runDoctor } from "../application/doctor.ts";
import { planRelease } from "../application/plan-release.ts";
import { proposeRelease } from "../application/propose-release.ts";
import { makeBlocker } from "../domain/doctor/model.ts";
import {
  parseDoctorArguments,
  parsePlanArguments,
  parseProposeArguments,
  safeCliToken,
} from "./arguments.ts";
import {
  configuredRepository,
  createDoctorPorts,
  createPlanPorts,
  createProposalPorts,
} from "./compose.ts";
import { renderHumanProposal, renderHumanReport, renderHumanPlan } from "./format.ts";

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

const topLevelHelp = `Rolling Release V2

Usage:
  release-log <command> [options]

Commands:
  doctor    Inspect local and Source release readiness without writing
  plan      Compute a read-only deterministic release plan from captured evidence
  propose   Generate and validate an exact local proposal tree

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

Computes a read-only deterministic release plan from a captured typed evidence
file and the exact local Git history. It never mutates Git, Source or a registry.

Options:
  --root <path>          Repository checkout to inspect (default: current directory)
  --repository <owner/name>  Exact Source repository to inspect
  --evidence <path>      Captured release-plan evidence JSON (required)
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
  --output <path>        New directory for the exact changed files (required)
  --json                 Print the versioned machine-readable manifest
  --help                 Show this help
`;

export interface CliRuntime {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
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

async function runDoctorCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = parseDoctorArguments(args);
  if (!parsed.ok) {
    runtime.stderr(`${parsed.error}\n`);
    return 1;
  }
  if (parsed.options.help) {
    runtime.stdout(doctorHelp);
    return 0;
  }
  const environment = runtime.env ?? process.env;
  const root = resolve(runtime.cwd ?? process.cwd(), parsed.options.root ?? ".");
  const repository = configuredRepository(parsed.options.repository, environment);
  if (repository === undefined) {
    runtime.stderr("Repository is required (use --repository owner/name or set TSS_REPO).\n");
    return 1;
  }
  if (!validRepository(repository)) {
    runtime.stderr("Repository must be an exact owner/name value.\n");
    return 1;
  }
  return emitDoctorReport(root, repository, environment, parsed.options.json, runtime);
}

async function runPlanCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = parsePlanArguments(args);
  if (!parsed.ok) {
    runtime.stderr(`${parsed.error}\n`);
    return 1;
  }
  if (parsed.options.help) {
    runtime.stdout(planHelp);
    return 0;
  }
  const environment = runtime.env ?? process.env;
  const root = resolve(runtime.cwd ?? process.cwd(), parsed.options.root ?? ".");
  const repository = configuredRepository(parsed.options.repository, environment);
  if (repository === undefined) {
    runtime.stderr("Repository is required (use --repository owner/name or set TSS_REPO).\n");
    return 1;
  }
  if (!validRepository(repository)) {
    runtime.stderr("Repository must be an exact owner/name value.\n");
    return 1;
  }
  if (parsed.options.evidence === undefined) {
    runtime.stderr("Evidence is required (use --evidence <path>).\n");
    return 1;
  }
  const evidencePath = resolve(root, parsed.options.evidence);
  try {
    const plan = await planRelease(createPlanPorts(root, repository, evidencePath));
    runtime.stdout(
      parsed.options.json ? `${JSON.stringify(plan, null, 2)}\n` : renderHumanPlan(plan),
    );
    return plan.status === "blocked" ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`plan: ${safeCliToken(message)}\n`);
    return 1;
  }
}

async function runProposeCommand(args: readonly string[], runtime: CliRuntime): Promise<number> {
  const parsed = parseProposeArguments(args);
  if (!parsed.ok) {
    runtime.stderr(`${parsed.error}\n`);
    return 1;
  }
  if (parsed.options.help) {
    runtime.stdout(proposeHelp);
    return 0;
  }
  const environment = runtime.env ?? process.env;
  const root = resolve(runtime.cwd ?? process.cwd(), parsed.options.root ?? ".");
  const repository = configuredRepository(parsed.options.repository, environment);
  if (repository === undefined) {
    runtime.stderr("Repository is required (use --repository owner/name or set TSS_REPO).\n");
    return 1;
  }
  if (!validRepository(repository)) {
    runtime.stderr("Repository must be an exact owner/name value.\n");
    return 1;
  }
  if (parsed.options.evidence === undefined) {
    runtime.stderr("Evidence is required (use --evidence <path>).\n");
    return 1;
  }
  if (parsed.options.output === undefined) {
    runtime.stderr("Output is required (use --output <path>).\n");
    return 1;
  }
  const evidencePath = resolve(root, parsed.options.evidence);
  // Retain raw components until the adapter has checked for traversal.
  const output = isAbsolute(parsed.options.output)
    ? parsed.options.output
    : root + sep + parsed.options.output;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);
  try {
    const proposal = await proposeRelease(
      createProposalPorts(root, repository, evidencePath, environment, controller.signal),
      output,
    );
    runtime.stdout(
      parsed.options.json
        ? `${JSON.stringify(proposal, null, 2)}\n`
        : renderHumanProposal(proposal),
    );
    return proposal.status === "blocked" ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    runtime.stderr(`propose: ${safeCliToken(message)}\n`);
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
  runtime.stderr(`Unknown command: ${safeCliToken(command)}\n`);
  return 1;
}
