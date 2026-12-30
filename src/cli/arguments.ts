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

interface DoctorArgumentState {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
}

type AppliedArgument =
  | { readonly ok: true; readonly state: DoctorArgumentState; readonly next: number }
  | { readonly ok: false; readonly error: string };

const initialState: DoctorArgumentState = {
  json: false,
  help: false,
  root: undefined,
  repository: undefined,
};

function optionError(name: string): string {
  if (name === "--root") return "--root requires a path";
  if (name === "--repository") return "--repository requires a repository";
  return `${name} requires a path or value`;
}

function applyArgument(
  state: DoctorArgumentState,
  args: readonly string[],
  index: number,
): AppliedArgument {
  const argument = args[index] ?? "";
  switch (argument) {
    case "--help":
    case "-h":
      return { ok: true, state: { ...state, help: true }, next: index };
    case "--json":
      return { ok: true, state: { ...state, json: true }, next: index };
    case "--root": {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: optionError(argument) };
      return { ok: true, state: { ...state, root: parsed.value }, next: parsed.next };
    }
    case "--repository": {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: optionError(argument) };
      return { ok: true, state: { ...state, repository: parsed.value }, next: parsed.next };
    }
    default:
      return { ok: false, error: `Unknown doctor option: ${safeCliToken(argument)}` };
  }
}

export function parseDoctorArguments(args: readonly string[]): ParsedDoctorArguments {
  let state = initialState;
  for (let index = 0; index < args.length; index++) {
    const applied = applyArgument(state, args, index);
    if (!applied.ok) return { ok: false, error: applied.error };
    state = applied.state;
    index = applied.next;
  }
  return { ok: true, options: state };
}

interface PlanArgumentState {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
  readonly evidence: string | undefined;
  readonly live: boolean;
}

const initialPlanState: PlanArgumentState = {
  json: false,
  help: false,
  root: undefined,
  repository: undefined,
  evidence: undefined,
  live: false,
};

function applyPlanArgument(
  state: PlanArgumentState,
  args: readonly string[],
  index: number,
):
  | { readonly ok: true; readonly state: PlanArgumentState; readonly next: number }
  | { readonly ok: false; readonly error: string } {
  const argument = args[index] ?? "";
  switch (argument) {
    case "--help":
    case "-h":
      return { ok: true, state: { ...state, help: true }, next: index };
    case "--json":
      return { ok: true, state: { ...state, json: true }, next: index };
    case "--root": {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      return { ok: true, state: { ...state, root: parsed.value }, next: parsed.next };
    }
    case "--repository": {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      return { ok: true, state: { ...state, repository: parsed.value }, next: parsed.next };
    }
    case "--live":
      return { ok: true, state: { ...state, live: true }, next: index };
    case "--evidence": {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      return { ok: true, state: { ...state, evidence: parsed.value }, next: parsed.next };
    }
    default:
      return { ok: false, error: `Unknown plan option: ${safeCliToken(argument)}` };
  }
}

export function parsePlanArguments(args: readonly string[]): ParsedPlanArguments {
  let state = initialPlanState;
  for (let index = 0; index < args.length; index++) {
    const applied = applyPlanArgument(state, args, index);
    if (!applied.ok) return { ok: false, error: applied.error };
    state = applied.state;
    index = applied.next;
  }
  return { ok: true, options: state };
}

export function parseProposeArguments(args: readonly string[]): ParsedProposeArguments {
  let state: ProposeOptions = {
    json: false,
    help: false,
    root: undefined,
    repository: undefined,
    evidence: undefined,
    live: false,
    output: undefined,
  };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    if (argument === "--help" || argument === "-h") {
      state = { ...state, help: true };
      continue;
    }
    if (argument === "--json") {
      state = { ...state, json: true };
      continue;
    }
    if (
      argument === "--root" ||
      argument === "--repository" ||
      argument === "--evidence" ||
      argument === "--output"
    ) {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) return { ok: false, error: optionError(argument) };
      state = { ...state, [argument.slice(2)]: parsed.value };
      index = parsed.next;
      continue;
    }
    return { ok: false, error: `Unknown propose option: ${safeCliToken(argument)}` };
  }
  return { ok: true, options: state };
}
