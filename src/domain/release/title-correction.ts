import { parseTitle, pullRequestImpact } from "./core.ts";

function normalized(title: string) {
  return title
    .trim()
    .replace(
      /^([A-Za-z]+(?:\([A-Za-z0-9._/-]+\))?!?): */u,
      (_, prefix: string) => prefix.toLowerCase() + ": ",
    );
}

function commitPrefix(message: string) {
  const subject = normalized(message.split(/\r?\n/u, 1)[0] ?? "");
  const parsed = parseTitle(subject);
  if (!parsed || !parsed.scope || !pullRequestImpact(subject)) return null;
  if (!parsed.breaking && /^\s*BREAKING[ -]CHANGE:/imu.test(message)) return null;
  return { type: parsed.type, scope: parsed.scope, breaking: parsed.breaking };
}

// Use complete, unanimous evidence. Branch names alone cannot determine a bump.
function agreedPrefix(branch: string, messages: readonly string[]) {
  const prefixes = messages.map(commitPrefix);
  const first = prefixes[0];
  if (
    !first ||
    !prefixes.every(
      (p) => p?.type === first.type && p.scope === first.scope && p.breaking === first.breaking,
    )
  )
    return null;
  const branchType = branch.split("/", 1)[0]?.toLowerCase();
  if (branchType !== first.type && parseTitle(branchType + ": branch")) return null;
  return first;
}

export function suggestTitle(
  title: string,
  branch: string,
  messages: readonly string[],
): string | null {
  if (pullRequestImpact(title) || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title)) return null;
  const clean = normalized(title);
  if (pullRequestImpact(clean)) return clean;

  const prefix = agreedPrefix(branch, messages);
  if (!prefix) return null;
  const subject = compatibleSubject(clean, prefix);
  if (!subject) return null;
  const candidate =
    prefix.type + "(" + prefix.scope + ")" + (prefix.breaking ? "!" : "") + ": " + subject;
  return pullRequestImpact(candidate) ? candidate : null;
}

function compatibleSubject(clean: string, prefix: NonNullable<ReturnType<typeof commitPrefix>>) {
  const explicit = parseTitle(clean);
  if (explicit?.scope || (!explicit && /[:!]/u.test(clean))) return null;
  if (explicit && (explicit.type !== prefix.type || explicit.breaking !== prefix.breaking))
    return null;
  return explicit?.description ?? clean;
}
