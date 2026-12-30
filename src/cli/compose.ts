import { createCiPort } from "../adapters/ci.ts";
import { systemClock } from "../adapters/clock.ts";
import { createGitPort } from "../adapters/git.ts";
import { createRegistryPort } from "../adapters/registry.ts";
import { createSourceForgePort } from "../adapters/source/forge.ts";
import { createWorkspacePort } from "../adapters/workspace.ts";
import type { DoctorPorts } from "../ports/doctor.ts";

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
