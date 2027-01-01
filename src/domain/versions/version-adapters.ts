import { getStaticTOMLValue, parseTOML, traverseNodes } from "toml-eslint-parser";
import type { AST } from "toml-eslint-parser";

export interface VersionPlan {
  readonly currentVersion: string | null;
  readonly nextVersion: string | null;
}

export class VersionFilesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VersionFilesError";
  }
}

export interface VersionFileUpdate {
  readonly version: string;
  readonly content: string;
}

export function expectedVersion(
  value: unknown,
  plan: VersionPlan,
  label: string,
): asserts value is string {
  if (
    typeof value !== "string" ||
    (plan.currentVersion !== null
      ? value !== plan.currentVersion
      : !["0.0.0", "0.1.0"].includes(value))
  )
    throw new VersionFilesError(
      `${label} must match the captured current version (or 0.0.0/0.1.0 during explicit bootstrap).`,
    );
}

function isPropertyToken(
  depth: number,
  value: string,
  next: string | undefined,
  key: string,
): boolean {
  return depth === 1 && value.startsWith('"') && next === ":" && JSON.parse(value) === key;
}

function jsonDepth(depth: number, token: string): number {
  if (token === "{" || token === "[") return depth + 1;
  if (token === "}" || token === "]") return depth - 1;
  return depth;
}

type JsonRange = { start: number; end: number };

function finishProperty(
  found: JsonRange | null,
  last: RegExpExecArray | undefined,
  start: number,
  label: string,
  key: string,
): JsonRange {
  if (found || !last)
    throw new VersionFilesError(
      `${label} must have exactly one ${key || "root package"} property.`,
    );
  return { start, end: last.index + last[0].length };
}

export function jsonPropertyRange(
  source: string,
  key: string,
  label: string,
): { start: number; end: number } | null {
  const tokens = [
    ...source.matchAll(
      /"(?:[^"\\]|\\.)*"|[{}[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/gu,
    ),
  ];
  let depth = 0;
  let start: number | undefined;
  let found: { start: number; end: number } | null = null;
  for (const [index, token] of tokens.entries()) {
    const value = token[0];
    if (depth === 1 && start !== undefined && (value === "," || value === "}")) {
      found = finishProperty(found, tokens[index - 1], start, label, key);
      start = undefined;
    }
    const nextDepth = jsonDepth(depth, value);
    if (nextDepth === depth && isPropertyToken(depth, value, tokens[index + 1]?.[0], key))
      start = tokens[index + 2]?.index;
    depth = nextDepth;
  }
  return found;
}

export function updatePackageVersion(source: string, plan: VersionPlan): VersionFileUpdate {
  let manifest: unknown;
  try {
    manifest = JSON.parse(source);
  } catch {
    throw new VersionFilesError("The root package.json must be valid JSON.");
  }
  if (typeof manifest !== "object" || manifest === null || !("version" in manifest))
    throw new VersionFilesError("The root package.json requires a string version.");
  expectedVersion(manifest.version, plan, "package.json version");
  const target = jsonPropertyRange(source, "version", "The root package.json");
  if (!target) throw new VersionFilesError("Missing package.json version token.");
  return {
    version: manifest.version,
    content:
      plan.nextVersion === null
        ? source
        : source.slice(0, target.start) +
          JSON.stringify(plan.nextVersion) +
          source.slice(target.end),
  };
}

export function keyPath(node: AST.TOMLKeyValue): readonly (string | number)[] {
  const keys = getStaticTOMLValue(node.key);
  if (node.parent.type === "TOMLTable") return [...node.parent.resolvedKey, ...keys];
  if (node.parent.type === "TOMLTopLevelTable") return keys;
  if (node.parent.parent.type === "TOMLKeyValue") return [...keyPath(node.parent.parent), ...keys];
  return [];
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pythonVersionChange(node: AST.TOMLKeyValue, source: string, plan: VersionPlan) {
  if (node.value.type !== "TOMLValue" || node.value.kind !== "string")
    throw new VersionFilesError("Python versions must be static string literals.");
  const [start, end] = node.value.range;
  const raw = source.slice(start, end);
  const quote = raw.startsWith('"""') ? '"""' : raw.startsWith("'''") ? "'''" : raw[0];
  if (!quote) throw new VersionFilesError("Missing TOML version string delimiter.");
  return { start, end, replacement: `${quote}${plan.nextVersion}${quote}` };
}

export function lockPackages(lock: Record<string, unknown>, error: string): unknown[] {
  if (!Array.isArray(lock.package)) throw new Error(error);
  return lock.package;
}

export type TextEdit = { start: number; end: number; replacement: string };

export function applyTextEdits(source: string, edits: TextEdit[]): string {
  let result = source;
  for (const edit of edits.toSorted((a, b) => b.start - a.start))
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  return result;
}

export function lockPackageVersion(
  ast: ReturnType<typeof parseTOML>,
  index: number,
  tableError: string,
  versionError: string,
) {
  const table = ast.body[0].body.find(
    (node) =>
      node.type === "TOMLTable" &&
      node.kind === "array" &&
      node.resolvedKey[0] === "package" &&
      node.resolvedKey[1] === index,
  );
  if (table?.type !== "TOMLTable") throw new Error(tableError);
  const value = table.body.find(
    (node) => JSON.stringify(getStaticTOMLValue(node.key)) === '["version"]',
  )?.value;
  if (value?.type !== "TOMLValue" || value.kind !== "string") throw new Error(versionError);
  return value;
}

export function updatePyprojectVersion(source: string, plan: VersionPlan): VersionFileUpdate {
  let ast: ReturnType<typeof parseTOML>;
  try {
    ast = parseTOML(source);
  } catch {
    throw new VersionFilesError("The root pyproject.toml must be valid TOML.");
  }
  const data = getStaticTOMLValue(ast);
  if (
    record(data.project) &&
    Array.isArray(data.project.dynamic) &&
    data.project.dynamic.includes("version")
  )
    throw new VersionFilesError(
      "Dynamic Python versions are unsupported; configure a static project.version or tool.poetry.version without executing a backend.",
    );
  const changes: { start: number; end: number; replacement: string }[] = [];
  let capturedVersion: string | undefined;
  traverseNodes(ast, {
    enterNode(node) {
      if (node.type !== "TOMLKeyValue") return;
      const path = keyPath(node);
      if (
        JSON.stringify(path) !== '["project","version"]' &&
        JSON.stringify(path) !== '["tool","poetry","version"]'
      )
        return;
      const value = getStaticTOMLValue(node.value);
      expectedVersion(value, plan, `pyproject.toml ${path.join(".")}`);
      if (capturedVersion !== undefined && capturedVersion !== value)
        throw new VersionFilesError("Python version fields disagree; align them before planning.");
      capturedVersion = value;
      changes.push(pythonVersionChange(node, source, plan));
    },
    leaveNode() {},
  });
  if (!changes.length || capturedVersion === undefined)
    throw new VersionFilesError(
      "pyproject.toml requires static project.version or tool.poetry.version; dynamic/backend-derived versions are not inferred.",
    );
  if (plan.nextVersion === null) return { version: capturedVersion, content: source };
  let result = source;
  for (const change of changes.toSorted((a, b) => b.start - a.start))
    result = result.slice(0, change.start) + change.replacement + result.slice(change.end);
  return { version: capturedVersion, content: result };
}
