export interface DoctorOptions {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
}

export interface PlanOptions {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
  readonly evidence: string | undefined;
  readonly live: boolean;
}

export interface ProposeOptions extends PlanOptions {
  readonly output: string | undefined;
  readonly write: boolean;
  readonly enableWrites: boolean;
}

export type ParsedDoctorArguments =
  | { readonly ok: true; readonly options: DoctorOptions }
  | { readonly ok: false; readonly error: string };

export type ParsedPlanArguments =
  | { readonly ok: true; readonly options: PlanOptions }
  | { readonly ok: false; readonly error: string };

export type ParsedProposeArguments =
  | { readonly ok: true; readonly options: ProposeOptions }
  | { readonly ok: false; readonly error: string };

export interface PublishOptions {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
  readonly evidence: string | undefined;
  readonly input: string | undefined;
  readonly enableWrites: boolean;
}

export type ParsedPublishArguments =
  | { readonly ok: true; readonly options: PublishOptions }
  | { readonly ok: false; readonly error: string };

export interface ImageOptions {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
  readonly evidence: string | undefined;
  readonly input: string | undefined;
  readonly enableWrites: boolean;
}

export interface MigrateOptions {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
  readonly startSha: string | undefined;
  readonly mapping: string | undefined;
  readonly observation: string | undefined;
  readonly consumers: string | undefined;
  readonly proposal: string | undefined;
  readonly dryRun: boolean;
}

export type ParsedMigrateArguments =
  | { readonly ok: true; readonly options: MigrateOptions }
  | { readonly ok: false; readonly error: string };

export type ParsedImageArguments =
  | { readonly ok: true; readonly options: ImageOptions }
  | { readonly ok: false; readonly error: string };

export function safeCliToken(value: string): string {
  const normalized = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, "?");
  return normalized.length > 64 ? `${normalized.slice(0, 61)}...` : normalized;
}

function optionValue(
  args: readonly string[],
  index: number,
  name: string,
):
  | { readonly ok: true; readonly value: string; readonly next: number }
  | { readonly ok: false; readonly error: string } {
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--"))
    return { ok: false, error: `${name} requires a path or value` };
  return { ok: true, value, next: index + 1 };
}

type AppliedArgument<T> =
  | { readonly ok: true; readonly state: T; readonly next: number }
  | { readonly ok: false; readonly error: string };

const initialState: DoctorOptions = {
  json: false,
  help: false,
  root: undefined,
  repository: undefined,
};
const initialPlanState: PlanOptions = { ...initialState, evidence: undefined, live: false };

function parseOptions<T>(
  args: readonly string[],
  initial: T,
  apply: (state: T, args: readonly string[], index: number) => AppliedArgument<T>,
) {
  let state = initial;
  for (let index = 0; index < args.length; index++) {
    const applied = apply(state, args, index);
    if (!applied.ok) return applied;
    state = applied.state;
    index = applied.next;
  }
  return { ok: true, options: state } as const;
}

function applyCommonOption<T extends DoctorOptions>(
  state: T,
  args: readonly string[],
  index: number,
  doctorErrors: boolean,
): AppliedArgument<T> | undefined {
  const argument = args[index];
  switch (argument) {
    case "--help":
    case "-h":
      return { ok: true, state: { ...state, help: true }, next: index };
    case "--json":
      return { ok: true, state: { ...state, json: true }, next: index };
    case "--root":
    case "--repository": {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok)
        return { ok: false, error: doctorErrors ? optionError(argument) : parsed.error };
      return {
        ok: true,
        state: { ...state, [argument.slice(2)]: parsed.value },
        next: parsed.next,
      };
    }
    default:
      return undefined;
  }
}

function optionError(name: string): string {
  if (name === "--root") return "--root requires a path";
  if (name === "--repository") return "--repository requires a repository";
  return `${name} requires a path or value`;
}

function applyArgument(
  state: DoctorOptions,
  args: readonly string[],
  index: number,
): AppliedArgument<DoctorOptions> {
  const argument = args[index] ?? "";
  switch (argument) {
    case "--help":
    case "-h":
    case "--json":
    case "--root":
    case "--repository": {
      return (
        applyCommonOption(state, args, index, true) ?? { ok: false, error: optionError(argument) }
      );
    }
    default:
      return { ok: false, error: `Unknown doctor option: ${redactArgument(argument)}` };
  }
}

export function parseDoctorArguments(args: readonly string[]): ParsedDoctorArguments {
  return parseOptions(args, initialState, applyArgument);
}

function applyPlanArgument(
  state: PlanOptions,
  args: readonly string[],
  index: number,
): AppliedArgument<PlanOptions> {
  const argument = args[index] ?? "";
  const common = applyCommonOption(state, args, index, false);
  if (common) return common;
  switch (argument) {
    case "--live":
      return { ok: true, state: { ...state, live: true }, next: index };
    case "--evidence": {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      return { ok: true, state: { ...state, evidence: parsed.value }, next: parsed.next };
    }
    default:
      return { ok: false, error: `Unknown plan option: ${redactArgument(argument)}` };
  }
}

export function parsePlanArguments(args: readonly string[]): ParsedPlanArguments {
  return parseOptions(args, initialPlanState, applyPlanArgument);
}

const proposalValueOptions = new Set(["--evidence", "--output"]);

function proposalFlag(
  state: ProposeOptions,
  args: readonly string[],
  index: number,
): AppliedArgument<ProposeOptions> | undefined {
  const argument = args[index];
  if (argument === "--write") return { ok: true, state: { ...state, write: true }, next: index };
  if (argument === "--enable-writes")
    return { ok: true, state: { ...state, enableWrites: true }, next: index };
  return applyCommonOption(state, args, index, true);
}

export function parseProposeArguments(args: readonly string[]): ParsedProposeArguments {
  let state: ProposeOptions = {
    ...initialPlanState,
    output: undefined,
    write: false,
    enableWrites: false,
  };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    const applied = proposalFlag(state, args, index);
    if (applied) {
      if (!applied.ok) return applied;
      state = applied.state;
      index = applied.next;
      continue;
    }
    if (proposalValueOptions.has(argument)) {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: optionError(argument) };
      state = { ...state, [argument.slice(2)]: parsed.value };
      index = parsed.next;
      continue;
    }
    return { ok: false, error: `Unknown propose option: ${redactArgument(argument)}` };
  }
  return { ok: true, options: state };
}

const publicationValues = new Set(["--root", "--repository", "--evidence", "--input"]);
function publicationFlag(value: string) {
  switch (value) {
    case "--help":
    case "-h":
      return "help";
    case "--json":
      return "json";
    case "--enable-writes":
      return "enableWrites";
    default:
      return null;
  }
}
export function parseImageArguments(args: readonly string[]): ParsedImageArguments {
  return publicationArguments(args, "image");
}

const migrateValueOptions = new Map([
  ["--root", "root"],
  ["--repository", "repository"],
  ["--start-sha", "startSha"],
  ["--mapping", "mapping"],
  ["--observation", "observation"],
  ["--consumers", "consumers"],
  ["--proposal", "proposal"],
] satisfies [string, keyof Omit<MigrateOptions, "json" | "help" | "dryRun">][]);

export function parseMigrateArguments(args: readonly string[]): ParsedMigrateArguments {
  let state: MigrateOptions = {
    json: false,
    help: false,
    root: undefined,
    repository: undefined,
    startSha: undefined,
    mapping: undefined,
    observation: undefined,
    consumers: undefined,
    proposal: undefined,
    dryRun: false,
  };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    switch (argument) {
      case "--help":
      case "-h":
        state = { ...state, help: true };
        continue;
      case "--json":
        state = { ...state, json: true };
        continue;
      case "--dry-run":
        state = { ...state, dryRun: true };
        continue;
    }

    const key = migrateValueOptions.get(argument);
    if (key === undefined) {
      return { ok: false, error: `Unknown migrate option: ${redactArgument(argument)}` };
    }
    const parsed = optionValue(args, index, argument);
    if (!parsed.ok) return { ok: false, error: optionError(argument) };
    state = { ...state, [key]: parsed.value };
    index = parsed.next;
  }
  return { ok: true, options: state };
}

export function parsePublishArguments(args: readonly string[]): ParsedPublishArguments {
  return publicationArguments(args, "publish");
}

function publicationArguments(
  args: readonly string[],
  command: "image" | "publish",
): ParsedPublishArguments {
  let state: PublishOptions = {
    json: false,
    help: false,
    root: undefined,
    repository: undefined,
    evidence: undefined,
    input: undefined,
    enableWrites: false,
  };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    const flag = publicationFlag(argument);
    if (flag) {
      state = { ...state, [flag]: true };
      continue;
    }
    if (publicationValues.has(argument)) {
      const value = optionValue(args, index, argument);
      if (!value.ok) return { ok: false, error: optionError(argument) };
      state = { ...state, [argument.slice(2)]: value.value };
      index = value.next;
      continue;
    }
    return { ok: false, error: `Unknown ${command} option: ${redactArgument(argument)}` };
  }
  return { ok: true, options: state };
}

export function redactArgument(value: string): string {
  return /^(?:--)?[a-z][a-z-]{0,35}$/u.test(value) ? value : "[redacted]";
}
