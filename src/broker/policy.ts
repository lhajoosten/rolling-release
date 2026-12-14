import { record } from "./protocol.ts";

export interface Grant {
  operation: string;
  repositoryId: string;
  ownerId: string;
  repository: string;
  ref: string;
  callerWorkflow: string;
  jobWorkflow: string;
  jobSha: string;
  events: readonly string[];
  appId: string;
  installationId: string;
  permissions: Readonly<Record<string, "read" | "write">>;
}

export const operationPattern = /^[a-z][a-z0-9-]+\/[a-z][a-z0-9-]+$/;
const idPattern = /^[1-9][0-9]{0,14}$/;
const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const workflowPath = /^(?:[A-Za-z0-9_.-]+\/){2}\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@[^\s]+$/;

function field(grant: Record<string, unknown>, key: string, pattern: RegExp): string {
  const value = grant[key];
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`Invalid token broker grant field ${key}.`);
  }
  return value;
}

function readPermissions(value: unknown): Grant["permissions"] {
  const permissions: Record<string, "read" | "write"> = {};
  const entries = Object.entries(record(value));
  if (entries.length === 0) {
    throw new Error("A token broker grant needs explicit permissions.");
  }
  for (const [permission, access] of entries) {
    if (
      !/^(checks|contents|pull_requests)$/.test(permission) ||
      (access !== "read" && access !== "write")
    ) {
      throw new Error("Invalid token broker grant permission.");
    }
    permissions[permission] = access;
  }
  return permissions;
}

export function parseGrant(value: unknown): Grant {
  const grant = record(value);
  const events: unknown = grant.events;
  if (
    !Array.isArray(events) ||
    events.length === 0 ||
    !events.every(
      (event: unknown): event is string =>
        event === "push" || event === "workflow_dispatch" || event === "workflow_run",
    )
  ) {
    throw new Error("Invalid token broker grant events.");
  }
  const repository = field(grant, "repository", repositoryPattern);
  const ref = field(grant, "ref", /^refs\/heads\/[A-Za-z0-9_./-]+$/);
  const callerWorkflow = field(grant, "callerWorkflow", workflowPath);
  if (
    !callerWorkflow.startsWith(`${repository}/.github/workflows/`) ||
    !callerWorkflow.endsWith(`@${ref}`)
  ) {
    throw new Error("The broker caller workflow must belong to the authorized repository and ref.");
  }
  return {
    operation: field(grant, "operation", operationPattern),
    repositoryId: field(grant, "repositoryId", idPattern),
    ownerId: field(grant, "ownerId", idPattern),
    repository,
    ref,
    callerWorkflow,
    jobWorkflow: field(grant, "jobWorkflow", workflowPath),
    jobSha: field(grant, "jobSha", /^[a-f0-9]{40}$/),
    events,
    appId: field(grant, "appId", idPattern),
    installationId: field(grant, "installationId", idPattern),
    permissions: readPermissions(grant.permissions),
  };
}

export function matchesGrant(
  grant: Grant,
  operation: string,
  claims: Record<string, unknown>,
): boolean {
  const event = claims.event_name;
  return (
    grant.operation === operation &&
    claims.runner_environment === "github-hosted" &&
    claims.repository_id === grant.repositoryId &&
    claims.repository_owner_id === grant.ownerId &&
    claims.repository === grant.repository &&
    claims.ref === grant.ref &&
    claims.ref_protected === "true" &&
    claims.workflow_ref === grant.callerWorkflow &&
    claims.job_workflow_ref === grant.jobWorkflow &&
    claims.job_workflow_sha === grant.jobSha &&
    typeof event === "string" &&
    grant.events.includes(event)
  );
}
