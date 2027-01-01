import type { ReleasePlanProvider } from "../release-plan/model.ts";

/** Captured PR metadata used by the deterministic release planner. */
export interface Change {
  readonly number: number;
  readonly title: string;
  readonly author: string | null;
  readonly requiredAction: string | null;
}

interface Input {
  readonly provider?: ReleasePlanProvider;
  readonly targetMajor?: number | undefined;
  readonly repository: string;
  readonly previousVersion: string | null;
  readonly changes: readonly Change[];
}

type Section = "features" | "fixes" | "documentation" | "maintenance";
interface ParsedChange {
  readonly change: Change;
  readonly description: string;
  readonly section: Section;
  readonly bump: number;
  readonly breaking: boolean;
}

const versions = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const authorPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/u;

const sourceAppPattern = /^([A-Za-z0-9][A-Za-z0-9-]*)\[app\]$/u;

function versionParts(version: string): [bigint, bigint, bigint] {
  const match = versions.exec(version);
  if (!match?.[1] || !match[2] || !match[3]) throw new Error(`Invalid stable version: ${version}`);
  return [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])];
}

function verifyChange(change: Change, numbers: Set<number>, provider: Input["provider"]): void {
  if (!Number.isSafeInteger(change.number) || change.number <= 0 || numbers.has(change.number))
    throw new Error(`Invalid or duplicate PR number: ${change.number}`);
  numbers.add(change.number);
  verifyAuthor(change, provider);

  if (
    change.requiredAction !== null &&
    (typeof change.requiredAction !== "string" || !change.requiredAction.trim())
  )
    throw new Error(`Invalid required action for PR #${change.number}.`);
}

function releaseImpact(type: string): Pick<ParsedChange, "section" | "bump"> {
  switch (type) {
    case "feat":
      return { section: "features", bump: 2 };
    case "fix":
    case "perf":
    case "revert":
      return { section: "fixes", bump: 1 };
    case "docs":
      return { section: "documentation", bump: 0 };
    default:
      return { section: "maintenance", bump: 0 };
  }
}

// Historical snapshots may contain unscoped titles. The live PR gate adds
// stricter scope and subject checks without changing historical rendering.
export function parseTitle(value: string) {
  const match =
    /^(feat|fix|perf|revert|docs|build|chore|ci|refactor|style|test)(?:\(([^()\r\n]+)\))?(!)?: ([^\r\n]+)$/u.exec(
      value,
    );
  if (!match?.[1] || !match[4]?.trim()) return null;
  const { section, bump } = releaseImpact(match[1]);
  const breaking = Boolean(match[3]);
  return {
    type: match[1],
    scope: match[2],
    description: match[4],
    section,
    breaking,
    bump: breaking ? 3 : bump,
  };
}

export function pullRequestImpact(value: string): string | null {
  const title = parseTitle(value);
  if (!title?.scope || !/^[a-z0-9]+(?:[./_-][a-z0-9]+)*$/u.test(title.scope)) return null;
  if (title.description.trim() !== title.description || !/[\p{L}\p{N}]/u.test(title.description))
    return null;
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return null;
  return (
    ["maintenance (no bump)", "patch", "minor", "major (minor before 1.0)"][title.bump] ?? null
  );
}

function summarizeChange(change: Change): ParsedChange {
  const title = parseTitle(change.title);
  if (!title) throw new Error(`Invalid conventional title for PR #${change.number}.`);
  const { description, section, breaking, bump } = title;
  return { change, description, section, breaking, bump };
}

function parse(input: Input): ParsedChange[] {
  if (
    !repositoryPattern.test(input.repository) ||
    input.repository.split("/").some((part) => part === "." || part === "..")
  )
    throw new Error("Invalid repository identity.");
  if (input.previousVersion !== null) versionParts(input.previousVersion);
  const numbers = new Set<number>();
  return input.changes
    .map((change) => {
      verifyChange(change, numbers, input.provider);
      return summarizeChange(change);
    })
    .toSorted((a, b) => a.change.number - b.change.number);
}

// Text from PRs must not create Markdown structure or HTML.
function literal(value: string): string {
  return Array.from(value.replace(/\s+/gu, " ").trim(), (character) => {
    const point = character.codePointAt(0) ?? 0;
    return point < 32 || point === 127 || "\\`*_{}[]()<>!&#|~".includes(character)
      ? `&#${point};`
      : character;
  }).join("");
}

export function renderRelease(input: Input & { readonly version: string }): string {
  versionParts(input.version);
  const changes = parse(input);
  const sections: readonly [Section, string][] = [
    ["features", "✨ Features"],
    ["fixes", "🐛 Fixes"],
    ["documentation", "📚 Documentation"],
    ["maintenance", "🔧 Internal maintenance"],
  ];
  const host =
    input.provider === "source" ? "https://source.tanstack.com/@" : "https://github.com/";
  const ref = (number: number) => `[#${number}](${host}${input.repository}/pull/${number})`;
  const credit = (author: string | null) => {
    if (author === null) return "";
    const app = input.provider === "source" ? sourceAppPattern.exec(author)?.[1] : undefined;
    const url = app
      ? "https://source.tanstack.com/apps/" + encodeURIComponent(app)
      : host + encodeURIComponent(author);
    return ` by [@${literal(author)}](${url})`;
  };
  const content: string[] = [`## v${input.version}`];
  for (const [section, heading] of sections) {
    if (section === "maintenance") {
      const actions = changes.filter(({ change }) => change.requiredAction !== null);
      if (actions.length)
        content.push(
          `### 🛠️ Required actions\n\n${actions.map(({ change }) => `- ${literal(change.requiredAction ?? "")} (${ref(change.number)})`).join("\n")}`,
        );
    }
    const entries = changes.filter((change) => change.section === section);
    if (!entries.length) continue;
    content.push(
      `### ${heading}\n\n${entries.map(({ change, description, breaking }) => `- ${breaking ? "**Breaking:** " : ""}${literal(description)} (${ref(change.number)})${credit(change.author)}`).join("\n")}`,
    );
  }
  if (input.previousVersion !== null && input.provider !== "source")
    content.push(
      `[Full changelog v${input.previousVersion}...v${input.version}](https://github.com/${input.repository}/compare/v${input.previousVersion}...v${input.version})`,
    );
  return `${content.join("\n\n")}\n`;
}

export function parseTargetMajor(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("targetMajor must be a positive safe integer.");
  return value;
}

function requestedMajor(input: Input): string | null {
  if (input.targetMajor === undefined) return null;
  const target = BigInt(parseTargetMajor(input.targetMajor));
  const current = input.previousVersion === null ? 0n : versionParts(input.previousVersion)[0];
  if (target > current + 1n) throw new Error("targetMajor cannot skip a major version.");
  if (target <= current || !input.changes.length) return null;
  return `${target}.0.0`;
}

export function planRelease(
  input: Input,
):
  | { readonly kind: "pending" }
  | { readonly kind: "release"; readonly version: string; readonly markdown: string } {
  const parsed = parse(input);
  const requested = requestedMajor(input);
  if (requested !== null)
    return {
      kind: "release",
      version: requested,
      markdown: renderRelease({ ...input, version: requested }),
    };
  const bump = Math.max(0, ...parsed.map((entry) => entry.bump));
  if (!bump) return { kind: "pending" };
  let version = "0.1.0";
  if (input.previousVersion !== null) {
    let [major, minor, patch] = versionParts(input.previousVersion);
    if (bump === 3 && major > 0n) {
      major++;
      minor = 0n;
      patch = 0n;
    } else if (bump >= 2) {
      minor++;
      patch = 0n;
    } else patch++;
    version = `${major}.${minor}.${patch}`;
  }
  return { kind: "release", version, markdown: renderRelease({ ...input, version }) };
}
function verifyAuthor(change: Change, provider: Input["provider"]) {
  if (
    change.author !== null &&
    !authorPattern.test(change.author) &&
    !(provider === "source" && sourceAppPattern.test(change.author))
  )
    throw new Error(`Invalid author for PR #${change.number}.`);
}
