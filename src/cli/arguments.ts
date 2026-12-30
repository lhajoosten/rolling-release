export interface DoctorOptions {
  readonly json: boolean;
  readonly help: boolean;
  readonly root: string | undefined;
  readonly repository: string | undefined;
}

export type ParsedDoctorArguments =
  | { readonly ok: true; readonly options: DoctorOptions }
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
  return name === "--root" ? "--root requires a path" : "--repository requires a repository";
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
