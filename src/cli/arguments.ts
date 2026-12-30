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

export function parseDoctorArguments(args: readonly string[]): ParsedDoctorArguments {
  let json = false;
  let help = false;
  let root: string | undefined;
  let repository: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index] ?? "";
    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--root" || argument === "--repository") {
      const parsed = optionValue(args, index, argument);
      if (!parsed.ok) {
        const message =
          argument === "--root" ? "--root requires a path" : "--repository requires a repository";
        return { ok: false, error: message };
      }
      index = parsed.next;
      if (argument === "--root") root = parsed.value;
      else repository = parsed.value;
      continue;
    }
    return { ok: false, error: `Unknown doctor option: ${safeCliToken(argument)}` };
  }
  return { ok: true, options: { json, help, root, repository } };
}
