import { getStaticTOMLValue, parseTOML, traverseNodes } from "toml-eslint-parser";
import type { AST } from "toml-eslint-parser";
import { keyPath, record } from "./version-adapters.ts";

const normalize = (name: string) => name.toLowerCase().replace(/[-_.]+/gu, "-");

function updateConstraint(value: string, previous: string, next: string): string {
  const escaped = previous.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const marker = value.indexOf(";");
  const requirement = marker < 0 ? value : value.slice(0, marker);
  return (
    requirement.replace(new RegExp(`(?<![0-9A-Za-z.])${escaped}(?![0-9A-Za-z.])`, "gu"), next) +
    (marker < 0 ? "" : value.slice(marker))
  );
}

export function uvSources(source: string): ReadonlyMap<string, unknown> {
  const ast = parseTOML(source);
  const data: unknown = getStaticTOMLValue(ast);
  const uv = record(data) && record(data.tool) && record(data.tool.uv) ? data.tool.uv : {};
  const sources = record(uv.sources) ? uv.sources : {};
  return new Map(Object.entries(sources).map(([name, value]) => [normalize(name), value]));
}

/** Change version specifiers only for uv dependencies explicitly sourced from this workspace. */
export function updateUvRequirements(
  source: string,
  memberNames: ReadonlySet<string>,
  previous: string,
  next: string,
  inheritedSources: ReadonlyMap<string, unknown> = new Map(),
): string {
  const sources = new Map([...inheritedSources, ...uvSources(source)]);
  const local = new Set<string>();
  const ambiguous = new Set<string>();
  for (const [name, value] of sources) {
    const alternatives = Array.isArray(value) ? value : [value];
    const workspace = alternatives.filter(
      (entry: unknown) => record(entry) && entry.workspace === true,
    );
    if (!workspace.length) continue;
    if (!memberNames.has(name)) throw new Error(`Unknown uv workspace dependency: ${name}`);
    const unconditional = workspace.every(
      (entry: unknown) =>
        record(entry) && !("marker" in entry) && !("extra" in entry) && !("group" in entry),
    );
    (workspace.length === alternatives.length && unconditional ? local : ambiguous).add(name);
  }
  return updateProjectRequirements(source, local, previous, next, ambiguous);
}

type Edit = { start: number; end: number; text: string };

function applyEdits(source: string, edits: Edit[]): string {
  let result = source;
  for (const edit of edits.toSorted((a, b) => b.start - a.start))
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  return result;
}

function isProjectRequirements(path: readonly (string | number)[]): boolean {
  return (
    (path[0] === "project" &&
      (path[1] === "dependencies" || path[1] === "optional-dependencies")) ||
    path[0] === "dependency-groups"
  );
}

type LocalRequirements = { local: ReadonlySet<string>; ambiguous: ReadonlySet<string> };
type VersionChange = { previous: string; next: string };

function updateProjectItem(
  item: AST.TOMLValue,
  source: string,
  { local, ambiguous }: LocalRequirements,
  { previous, next }: VersionChange,
  edits: Edit[],
) {
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)/u.exec(String(item.value));
  if (!match?.[1]) return;
  const name = normalize(match[1]);
  if (!local.has(name) && !ambiguous.has(name)) return;
  const raw = source.slice(...item.range);
  const changed = updateConstraint(raw, previous, next);
  if (changed !== raw && ambiguous.has(name))
    throw new Error(`Ambiguous uv workspace sources for dependency: ${name}`);
  if (changed !== raw) edits.push({ start: item.range[0], end: item.range[1], text: changed });
}

function projectRequirementEdits(
  node: AST.TOMLKeyValue,
  source: string,
  requirements: LocalRequirements,
  version: VersionChange,
  edits: Edit[],
) {
  if (node.value.type !== "TOMLArray" || !isProjectRequirements(keyPath(node))) return;
  for (const item of node.value.elements) {
    if (item.type === "TOMLValue" && item.kind === "string")
      updateProjectItem(item, source, requirements, version, edits);
  }
}

function updateLockProperties(
  item: AST.TOMLInlineTable,
  source: string,
  previous: string,
  next: string,
  edits: Edit[],
) {
  for (const property of item.body) {
    if (
      JSON.stringify(getStaticTOMLValue(property.key)) !== '["specifier"]' ||
      property.value.type !== "TOMLValue" ||
      property.value.kind !== "string"
    )
      continue;
    const raw = source.slice(...property.value.range);
    const changed = updateConstraint(raw, previous, next);
    if (changed !== raw)
      edits.push({ start: property.value.range[0], end: property.value.range[1], text: changed });
  }
}

function isMemberSource(
  item: AST.TOMLInlineTable,
  members: ReadonlyMap<string, { path: string }>,
): boolean {
  const data: unknown = getStaticTOMLValue(item);
  if (!record(data) || typeof data.name !== "string") return false;
  const member = members.get(normalize(data.name));
  return Boolean(member && (data.editable === member.path || data.virtual === member.path));
}

function lockRequirementEdits(
  node: AST.TOMLKeyValue,
  source: string,
  members: ReadonlyMap<string, { path: string }>,
  { previous, next }: VersionChange,
  edits: Edit[],
) {
  if (node.value.type !== "TOMLArray") return;
  const path = keyPath(node);
  if (path[0] !== "package" || path[2] !== "metadata" || path[3] !== "requires-dist") return;
  for (const item of node.value.elements) {
    if (item.type !== "TOMLInlineTable") continue;
    if (!isMemberSource(item, members)) continue;
    updateLockProperties(item, source, previous, next, edits);
  }
}

function editRequirements(
  source: string,
  visit: (node: AST.TOMLKeyValue, edits: Edit[]) => void,
): string {
  const edits: Edit[] = [];
  traverseNodes(parseTOML(source), {
    enterNode(node) {
      if (node.type === "TOMLKeyValue") visit(node, edits);
    },
    leaveNode() {},
  });
  return applyEdits(source, edits);
}

/** Change only requirements whose names have a verified local source. */
export function updateProjectRequirements(
  source: string,
  local: ReadonlySet<string>,
  previous: string,
  next: string,
  ambiguous: ReadonlySet<string> = new Set(),
): string {
  return editRequirements(source, (node, edits) =>
    projectRequirementEdits(node, source, { local, ambiguous }, { previous, next }, edits),
  );
}

/** Update lock metadata only when an editable/virtual source identifies a workspace member. */
export function updateUvLockRequirements(
  source: string,
  members: ReadonlyMap<string, { path: string }>,
  previous: string,
  next: string,
): string {
  return editRequirements(source, (node, edits) =>
    lockRequirementEdits(node, source, members, { previous, next }, edits),
  );
}
