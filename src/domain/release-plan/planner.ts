import { releaseComparison, releaseHeading } from "./changelog.ts";
import type {
  NativePullRequestEvidence,
  ReleaseChangeSection,
  ReleasePlanChange,
  ReleasePlanProvider,
} from "./model.ts";

export interface ParsedConventionalSubject {
  readonly type: string;
  readonly scope: string | null;
  readonly description: string;
  readonly breaking: boolean;
  readonly section: ReleaseChangeSection;
  readonly bump: 0 | 1 | 2 | 3;
}

const conventionalSubject =
  /^(feat|fix|perf|revert|docs|build|chore|ci|refactor|style|test)(?:\(([^()\r\n]+)\))?(!)?: ([^\r\n]+)$/u;
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const releaseWrapper = /^chore\(release\): v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const authorPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/u;
const sourceAppPattern = /^([A-Za-z0-9][A-Za-z0-9-]*)\[app\]$/u;

export function isReleaseWrapper(subject: string): boolean {
  return releaseWrapper.test(subject);
}

export function isValidAuthor(author: string): boolean {
  return authorPattern.test(author) || sourceAppPattern.test(author);
}

export function parseConventionalSubject(subject: string): ParsedConventionalSubject | null {
  const match = conventionalSubject.exec(subject);
  if (!match) return null;
  const type = match[1];
  const description = match[4];
  if (!type || !description || description.trim() !== description) return null;
  if (!/[\p{L}\p{N}]/u.test(description) || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(subject)) return null;

  const breaking = Boolean(match[3]);
  const section = sectionFor(type);
  const impact = impactFor(type);
  return {
    type,
    scope: match[2] ?? null,
    description,
    breaking,
    section,
    bump: breaking ? 3 : impact,
  };
}

function sectionFor(type: string): ReleaseChangeSection {
  switch (type) {
    case "feat":
      return "features";
    case "fix":
    case "revert":
      return "bugfixes";
    case "docs":
      return "documentation";
    default:
      return "maintenance";
  }
}

function impactFor(type: string): 0 | 1 | 2 {
  switch (type) {
    case "feat":
      return 2;
    case "fix":
    case "perf":
    case "revert":
      return 1;
    default:
      return 0;
  }
}

export function parseStableVersion(value: string): readonly [bigint, bigint, bigint] | null {
  const match = stableVersion.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])];
}

export function compareVersions(
  left: readonly [bigint, bigint, bigint],
  right: readonly [bigint, bigint, bigint],
): number {
  for (const index of [0, 1, 2] as const) {
    const difference = left[index] - right[index];
    if (difference !== 0n) return difference > 0n ? 1 : -1;
  }
  return 0;
}

function reviewedMajor(
  baseline: readonly [bigint, bigint, bigint] | null,
  targetMajor: number,
): string | null {
  const target = BigInt(targetMajor);
  const current = baseline?.[0] ?? 0n;
  if (target > current && target <= current + 1n) return `${target}.0.0`;
  if (target <= current) return null;
  throw new Error("targetMajor cannot skip a major version");
}

export function nextVersion(
  baseline: readonly [bigint, bigint, bigint] | null,
  bump: 0 | 1 | 2 | 3,
  targetMajor: number | undefined,
): string | null {
  if (targetMajor !== undefined) return reviewedMajor(baseline, targetMajor);
  if (bump === 0) return null;
  if (baseline === null) return "0.1.0";
  const [major, minor, patch] = baseline;
  if (bump === 3 && major > 0n) return `${major + 1n}.0.0`;
  if (bump >= 2) return `${major}.${minor + 1n}.0`;
  return `${major}.${minor}.${patch + 1n}`;
}

// Markdown source remains literal. Valid conventional subjects are preserved; only
// characters that could create structure or executable markup are escaped.
export function escapeLiteral(value: string): string {
  return Array.from(value, (character) => {
    const point = character.codePointAt(0) ?? 0;
    return point < 32 || point === 127 || "\\`*_{}[]<>&#|~".includes(character)
      ? `&#${point};`
      : character;
  }).join("");
}

function pullRequestUrl(repository: string, number: number, provider: ReleasePlanProvider): string {
  if (provider === "ado") {
    const [org, project, repo] = repository.split("/");
    return (
      "https://dev.azure.com/" +
      org +
      "/" +
      project +
      "/_git/" +
      repo +
      "/pullrequest/" +
      String(number)
    );
  }
  if (provider === "github") return `https://github.com/${repository}/pull/${String(number)}`;
  return `https://source.tanstack.com/@${repository}/pull/${String(number)}`;
}

function authorUrl(author: string, provider: ReleasePlanProvider): string {
  const app = sourceAppPattern.exec(author)?.[1];
  if (provider === "github") {
    if (app !== undefined) return `https://github.com/apps/${encodeURIComponent(app)}`;
    if (author.endsWith("[bot]"))
      return `https://github.com/apps/${encodeURIComponent(author.slice(0, -5))}`;
    return `https://github.com/${encodeURIComponent(author)}`;
  }
  return app
    ? `https://source.tanstack.com/apps/${encodeURIComponent(app)}`
    : `https://source.tanstack.com/@${encodeURIComponent(author)}`;
}

function entry(
  repository: string,
  change: ReleasePlanChange,
  provider: ReleasePlanProvider,
): string {
  if (provider === "ado")
    return (
      "- " +
      escapeLiteral(change.subject) +
      " ([#" +
      String(change.pullRequest) +
      "](" +
      pullRequestUrl(repository, change.pullRequest, provider) +
      "), by " +
      escapeLiteral(change.author) +
      ")"
    );
  return `- ${escapeLiteral(change.subject)} ([#${String(change.pullRequest)}](${pullRequestUrl(
    repository,
    change.pullRequest,
    provider,
  )}), by [@${escapeLiteral(change.author)}](${authorUrl(change.author, provider)}))`;
}

const sections: readonly [ReleaseChangeSection, string][] = [
  ["features", "Features"],
  ["bugfixes", "Bugfixes"],
  ["documentation", "Documentation"],
  ["maintenance", "Maintenance"],
];

export function englishList(items: readonly string[]): string {
  if (items.length < 2) return items.join("");
  if (items.length === 2) return items.join(" and ");
  return items.slice(0, -1).join(", ") + ", and " + items.at(-1);
}

export function defaultReleaseSummary(changes: readonly ReleasePlanChange[]): string {
  const counts = Map.groupBy(changes, (change) => change.section);
  const categories = [
    ["features", "feature", "features"],
    ["bugfixes", "fix", "fixes"],
    ["documentation", "documentation update", "documentation updates"],
    ["maintenance", "maintenance update", "maintenance updates"],
  ] as const;
  const labels = categories.flatMap(([section, singular, plural]) => {
    const count = counts.get(section)?.length ?? 0;
    return count ? [String(count) + " " + (count === 1 ? singular : plural)] : [];
  });
  const breaking = changes.filter((change) => change.breaking).length;
  const text = labels.length
    ? "This release includes " + englishList(labels) + "."
    : "This release has no listed changes.";
  return breaking ? text + " It includes breaking changes." : text;
}

export function selectRequiredActions(
  pulls: readonly Pick<NativePullRequestEvidence, "number" | "requiredAction">[],
  changes: readonly ReleasePlanChange[],
) {
  const numbers = new Set(changes.map((change) => change.pullRequest));
  return pulls
    .filter((pull) => pull.requiredAction !== null && numbers.has(pull.number))
    .map((pull) => ({ pullRequest: pull.number, action: pull.requiredAction ?? "" }))
    .toSorted((left, right) => left.pullRequest - right.pullRequest);
}

interface NotesInput {
  readonly repository: string;
  readonly version: string;
  readonly date: string;
  readonly changes: readonly ReleasePlanChange[];
  readonly requiredActions: readonly { readonly pullRequest: number; readonly action: string }[];
  readonly provider?: ReleasePlanProvider;
  readonly draftSummary?: string;
  readonly previousVersion?: string | null;
}

export function renderReleaseNotes(input: NotesInput): string {
  const notes = renderNotes(input, "changelog");
  if (!input.previousVersion) return notes;
  const comparison = releaseComparison(
    { ...input, provider: input.provider ?? "source" },
    input.previousVersion,
  );
  return notes + "\n**Full changelog**: " + comparison + "\n";
}

export function renderPullRequestNotes(input: NotesInput): string {
  return renderNotes(input, "proposal");
}

function noteHeadings(input: NotesInput, layout: "changelog" | "proposal") {
  const title = releaseHeading(input);
  return layout === "proposal"
    ? [
        "# " + title,
        "### Summary",
        escapeLiteral(input.draftSummary ?? defaultReleaseSummary(input.changes)),
        "---",
        "### What changed:",
      ]
    : ["## " + title, "### Summary", defaultReleaseSummary(input.changes), "### What changed"];
}

export function changeGroups(changes: readonly ReleasePlanChange[]) {
  const ordinary = changes.filter((c) => !c.breaking);
  const groups = sections.map(([section, heading]) => ({
    heading: "#### " + heading,
    entries: ordinary.filter((c) => c.section === section),
  }));
  groups.push({ heading: "**Breaking changes**:", entries: changes.filter((c) => c.breaking) });
  return groups.filter((group) => group.entries.length > 0);
}

function renderNotes(input: NotesInput, layout: "changelog" | "proposal"): string {
  const provider = input.provider ?? "source";
  const content = noteHeadings(input, layout);
  if (layout === "proposal" && !input.changes.length) content.splice(3);
  for (const { heading, entries } of changeGroups(input.changes))
    content.push(
      heading +
        "\n\n" +
        entries.map((change) => entry(input.repository, change, provider)).join("\n"),
    );
  if (input.requiredActions.length > 0)
    content.push(
      `### Required actions\n\n${input.requiredActions
        .map(
          ({ pullRequest, action }) =>
            `- ${escapeLiteral(action)} ([#${String(pullRequest)}](${pullRequestUrl(
              input.repository,
              pullRequest,
              provider,
            )}))`,
        )
        .join("\n")}`,
    );

  return `${content.join("\n\n")}\n`;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  return !Array.isArray(value);
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!isPlainObject(value)) return "{}";
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .toSorted(([left], [right]) => {
      if (left < right) return -1;
      return left > right ? 1 : 0;
    })
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
  return `{${entries.join(",")}}`;
}
