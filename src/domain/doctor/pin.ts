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

const referencePattern =
  /src:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([a-f0-9]{40}|[a-f0-9]{64})\/([A-Za-z0-9_./-]+)/gu;
const rollingReleaseRepository = "lhajoosten/rolling-release";

function stripComments(content: string): string {
  return content.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
}

function activeImport(content: string, repository: string): boolean {
  const source = stripComments(content);
  return source.includes(`from 'src:${repository}@`) || source.includes(`from "src:${repository}@`);
}

function referencesIn(workflow: WorkflowSource): SourceReference[] {
  const references: SourceReference[] = [];
  const content = stripComments(workflow.content);
  for (const match of content.matchAll(referencePattern)) {
    const repository = match[1];
    const commitSha = match[2];
    const path = match[3];
    if (repository === undefined || commitSha === undefined || path === undefined) continue;
    if (repository !== rollingReleaseRepository || !activeImport(workflow.content, repository))
      continue;
    references.push({ repository, commitSha, workflowPath: workflow.path });
  }
  return references;
}

export function sourceReferences(workflows: readonly WorkflowSource[]): SourceReference[] {
  const sortedWorkflows = [...workflows].toSorted((left, right) =>
    left.path < right.path ? -1 : 1,
  );
  return sortedWorkflows.flatMap(referencesIn);
}

export function runtimeReferences(workflow: WorkflowSource): string[] {
  const references: string[] = [];
  const pattern = /rollingRelease\s*\(\s*\{\s*revision\s*:\s*'([a-f0-9]{40}|[a-f0-9]{64})'\s*\}/gu;
  for (const match of stripComments(workflow.content).matchAll(pattern)) {
    const commitSha = match[1];
    if (commitSha !== undefined) references.push(commitSha);
  }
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
