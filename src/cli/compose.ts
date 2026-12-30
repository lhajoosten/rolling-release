import { readFile } from "node:fs/promises";

import { createCiPort } from "../adapters/ci.ts";
import { systemClock } from "../adapters/clock.ts";
import { createGitPort } from "../adapters/git.ts";
import { createReleaseGitPort } from "../adapters/release-git.ts";
import { createRegistryPort } from "../adapters/registry.ts";
import { createSourceForgePort } from "../adapters/source/forge.ts";
import { createReleasePlanWorkspacePort, createWorkspacePort } from "../adapters/workspace.ts";
import type { DoctorPorts } from "../ports/doctor.ts";
import type { ReleasePlanPorts } from "../ports/release-plan.ts";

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
  const workspace = createReleasePlanWorkspacePort(root);
  return {
    repository,
    provider: "source",
    git: createReleaseGitPort(root),
    readEvidence: async () => JSON.parse(await readFile(evidencePath, "utf8")),
    readConfig: workspace.readConfig,
    readChangelog: workspace.readChangelog,
  };
}
