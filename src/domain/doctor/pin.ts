import { parseSync } from "oxc-parser";
import { isFullGitObjectId } from "../git/object-id.ts";
import type { PinReport } from "./model.ts";

export interface SourceReference {
  readonly repository: string;
  readonly commitSha: string;
  readonly workflowPath: string;
}

export interface WorkflowSource {
  readonly path: string;
  readonly content: string;
}

const rollingReleaseRepository = "lhajoosten/rolling-release";
// Source's `src:` pin contract for workflow imports: src:<owner>/<name>@<full-sha>/<path>.
const sourceImportPattern =
  /^src:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([a-f0-9]{40}|[a-f0-9]{64})\/(.+)$/u;
const runtimeEntryPoints = new Set(["rollingRelease", "releasePlan"]);
const revisionProperties = new Set(["revision", "previewRevision"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Depth-first walk over the parsed AST. Only objects carrying a string `type` are
// treated as nodes, and the `parent` back-reference is never followed, so commented
// out or string-embedded code can never be mistaken for a real import or invocation.
function visitAst(node: unknown, visit: (node: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) visitAst(item, visit);
    return;
  }
  if (!isRecord(node)) return;
  if (typeof node["type"] === "string") visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key !== "parent" && typeof value === "object" && value !== null) visitAst(value, visit);
  }
}

function parseWorkflow(content: string): unknown {
  return parseSync("workflow.ts", content, { sourceType: "module" }).program;
}

function referencesIn(workflow: WorkflowSource): SourceReference[] {
  const references: SourceReference[] = [];
  visitAst(parseWorkflow(workflow.content), (node) => {
    if (node["type"] !== "ImportDeclaration") return;
    const source = node["source"];
    if (!isRecord(source)) return;
    const specifier = source["value"];
    if (typeof specifier !== "string") return;
    const match = sourceImportPattern.exec(specifier);
    if (match === null) return;
    const repository = match[1];
    const commitSha = match[2];
    if (repository === undefined || commitSha === undefined) return;
    if (repository !== rollingReleaseRepository) return;
    references.push({ repository, commitSha, workflowPath: workflow.path });
  });
  return references;
}

export function sourceReferences(workflows: readonly WorkflowSource[]): SourceReference[] {
  const sortedWorkflows = [...workflows].toSorted((left, right) =>
    left.path < right.path ? -1 : 1,
  );
  return sortedWorkflows.flatMap(referencesIn);
}

function collectRevisions(args: readonly unknown[], references: string[]): void {
  for (const arg of args) {
    if (!isRecord(arg)) continue;
    if (arg["type"] !== "ObjectExpression") continue;
    const properties = arg["properties"];
    if (!Array.isArray(properties)) continue;
    for (const property of properties) {
      const revision = revisionFromProperty(property);
      if (revision !== null) references.push(revision);
    }
  }
}

function revisionFromProperty(property: unknown): string | null {
  if (!isRecord(property)) return null;
  if (property["type"] !== "Property") return null;
  const key = property["key"];
  if (!isRecord(key)) return null;
  const keyName = key["name"];
  if (typeof keyName !== "string" || !revisionProperties.has(keyName)) return null;
  const value = property["value"];
  if (!isRecord(value)) return null;
  if (value["type"] !== "Literal") return null;
  const revision = value["value"];
  return typeof revision === "string" && isFullGitObjectId(revision) ? revision : null;
}

export function runtimeReferences(workflow: WorkflowSource): string[] {
  const references: string[] = [];
  visitAst(parseWorkflow(workflow.content), (node) => {
    if (node["type"] !== "CallExpression") return;
    const callee = node["callee"];
    if (!isRecord(callee)) return;
    const calleeName = callee["name"];
    if (typeof calleeName !== "string" || !runtimeEntryPoints.has(calleeName)) return;
    const args = node["arguments"];
    if (!Array.isArray(args)) return;
    collectRevisions(args, references);
  });
  return references;
}

export function uniqueSourceReferences(references: readonly SourceReference[]): SourceReference[] {
  const unique = new Map<string, SourceReference>();
  for (const reference of references)
    unique.set(`${reference.repository}@${reference.commitSha}`, reference);
  return [...unique.values()];
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

function parseLock(lock: string | null): Record<string, unknown> | null {
  if (lock === null) return null;
  try {
    return record(JSON.parse(lock));
  } catch {
    return null;
  }
}

function hasMatchingTree(entry: Record<string, unknown>, commitSha: string): boolean {
  return (
    entry.commit === commitSha &&
    isFullGitObjectId(entry.tree) &&
    entry.tree.length === commitSha.length
  );
}

function hasDigest(entry: Record<string, unknown>): boolean {
  return typeof entry.hash === "string" && /^sha256:[a-f0-9]{64}$/u.test(entry.hash);
}

export interface SourceLockValidation {
  readonly consistent: boolean;
  readonly tree: string | null;
}

export function validateSourceLock(
  lock: string | null,
  repository: string,
  commitSha: string,
): SourceLockValidation {
  const data = parseLock(lock);
  if (!data || data.version !== 1) return { consistent: false, tree: null };
  const imports = record(data.imports);
  if (!imports) return { consistent: false, tree: null };
  const entry = record(imports[`${repository}@${commitSha}`]);
  if (!entry) return { consistent: false, tree: null };
  if (!hasMatchingTree(entry, commitSha) || !hasDigest(entry))
    return { consistent: false, tree: null };
  return { consistent: true, tree: typeof entry.tree === "string" ? entry.tree : null };
}

export function consistentSourceLock(
  lock: string | null,
  repository: string,
  commitSha: string,
): boolean {
  return validateSourceLock(lock, repository, commitSha).consistent;
}

export function missingPinReport(lockPresent: boolean): PinReport {
  return {
    status: "missing",
    repository: null,
    commitSha: null,
    workflowPath: null,
    lockPresent,
    lockConsistent: false,
    reachable: true,
  };
}

export function ambiguousPinReport(lockPresent: boolean): PinReport {
  return {
    status: "ambiguous",
    repository: null,
    commitSha: null,
    workflowPath: null,
    lockPresent,
    lockConsistent: false,
    reachable: true,
  };
}

export function selectedPinReport(
  reference: SourceReference,
  lockPresent: boolean,
  lockConsistent: boolean,
  reachable: boolean,
  statusOverride?: PinReport["status"],
): PinReport {
  const status =
    statusOverride ?? (!reachable ? "unreachable" : lockConsistent ? "reachable" : "lock-mismatch");
  return {
    status,
    repository: reference.repository,
    commitSha: reference.commitSha,
    workflowPath: reference.workflowPath,
    lockPresent,
    lockConsistent,
    reachable,
  };
}
