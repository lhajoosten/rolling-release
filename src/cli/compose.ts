import { parseUniqueJson } from "../domain/config/unique-json.ts";
import { readFile } from "node:fs/promises";

import { createCiPort } from "../adapters/ci.ts";
import { systemClock } from "../adapters/clock.ts";
import { createGitPort } from "../adapters/git.ts";
import { createReleaseGitPort } from "../adapters/release-git.ts";
import { createProposalPort } from "../adapters/proposal.ts";
import { createRegistryPort } from "../adapters/registry.ts";
import { createSourceForgePort } from "../adapters/source/forge.ts";
import { createWorkspacePort } from "../adapters/workspace.ts";
import type { DoctorPorts } from "../ports/doctor.ts";
import type { ReleasePlanPorts } from "../ports/release-plan.ts";
import type { ReleaseProposalPorts } from "../ports/proposal.ts";

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}

export function configuredRepository(
  explicit: string | undefined,
  environment: NodeJS.ProcessEnv,
): string | undefined {
  return (
    nonEmpty(explicit) ??
    nonEmpty(environment.ROLLING_RELEASE_REPOSITORY) ??
    nonEmpty(environment.TSS_REPO) ??
    nonEmpty(environment.ROLLING_RELEASE_SOURCE_REPOSITORY)
  );
}

export function createDoctorPorts(
  root: string,
  repository: string,
  environment: NodeJS.ProcessEnv,
): DoctorPorts {
  return {
    repository,
    provider: "source",
    workspace: createWorkspacePort(root),
    git: createGitPort(root),
    forge: createSourceForgePort({
      repository,
      token: nonEmpty(environment.TSS_TOKEN),
      baseUrl: nonEmpty(environment.TSS_FORGE_URL),
    }),
    ci: createCiPort(environment),
    registry: createRegistryPort({ environment }),
    clock: systemClock,
  };
}

export function createPlanPorts(
  root: string,
  repository: string,
  evidencePath: string,
): ReleasePlanPorts {
  return {
    repository,
    provider: "source",
    git: createReleaseGitPort(root),
    readEvidence: async () => parseUniqueJson(await readFile(evidencePath, "utf8")),
  };
}

export function createProposalPorts(
  root: string,
  repository: string,
  evidencePath: string,
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): ReleaseProposalPorts {
  return {
    ...createPlanPorts(root, repository, evidencePath),
    proposal: createProposalPort(root, { environment, signal }),
  };
}
