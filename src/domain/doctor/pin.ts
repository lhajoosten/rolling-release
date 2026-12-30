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

function referencesIn(workflow: WorkflowSource): SourceReference[] {
  const references: SourceReference[] = [];
  for (const match of workflow.content.matchAll(referencePattern)) {
    const repository = match[1];
    const commitSha = match[2];
    const path = match[3];
    if (repository === undefined || commitSha === undefined || path === undefined) continue;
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

export function consistentSourceLock(
  lock: string | null,
  repository: string,
  commitSha: string,
): boolean {
  if (lock === null) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(lock);
  } catch {
    return false;
  }
  const data = record(parsed);
  if (!data || data.version !== 1) return false;
  const imports = record(data.imports);
  if (!imports) return false;
  const entry = record(imports[`${repository}@${commitSha}`]);
  if (!entry || entry.commit !== commitSha) return false;
  return (
    isFullGitObjectId(entry.tree) &&
    entry.tree.length === commitSha.length &&
    typeof entry.hash === "string" &&
    /^sha256:[a-f0-9]{64}$/u.test(entry.hash)
  );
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
): PinReport {
  const status = !reachable ? "unreachable" : lockConsistent ? "reachable" : "lock-mismatch";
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
