import { parseUniqueJson } from "../domain/config/unique-json.ts";
import { readFile } from "node:fs/promises";

import { collectReleaseEvidence } from "../application/collect-release-evidence.ts";
import { createCiPort } from "../adapters/ci.ts";
import { systemClock } from "../adapters/clock.ts";
import { createGitPort } from "../adapters/git.ts";
import { createUnsupportedImagePublicationPort } from "../adapters/image.ts";
import { createReleaseGitPort } from "../adapters/release-git.ts";
import { createProposalPort } from "../adapters/proposal.ts";
import { createRegistryPort } from "../adapters/registry.ts";
import { createSourceForgePort } from "../adapters/source/forge.ts";
import { createSourceProposalLifecyclePort } from "../adapters/source/lifecycle.ts";
import {
  createSourcePublicationAuthorityPort,
  createSourcePublicationGitPort,
  createSourcePublicationPort,
} from "../adapters/source/publication.ts";
import { createWorkspacePort } from "../adapters/workspace.ts";
import type { Clock, DoctorPorts } from "../ports/doctor.ts";
import type { ImagePublicationPort, PreparedImagePublicationPorts } from "../ports/image.ts";
import type { ReleasePlanPorts } from "../ports/release-plan.ts";
import type { ReleaseProposalPorts } from "../ports/proposal.ts";
import type { ProposalLifecyclePort, ReleaseLifecyclePorts } from "../ports/lifecycle.ts";
import type {
  ReleasePublicationAuthorityPort,
  ReleasePublicationGitPort,
  ReleasePublicationPort,
  ReleasePublicationUseCasePorts,
} from "../ports/publication.ts";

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

export interface LivePlanCompositionOptions {
  readonly fetch?: typeof fetch;
  readonly clock?: Clock;
}

export function createLivePlanPorts(
  root: string,
  repository: string,
  environment: NodeJS.ProcessEnv,
  options: LivePlanCompositionOptions = {},
): ReleasePlanPorts {
  const git = createReleaseGitPort(root);
  const forge = createSourceForgePort({
    repository,
    token: nonEmpty(environment.TSS_READ_TOKEN),
    baseUrl: nonEmpty(environment.TSS_FORGE_URL),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  return {
    repository,
    provider: "source",
    git,
    liveEvidence: true,
    readEvidence: () =>
      collectReleaseEvidence({
        repository,
        git,
        forge,
        clock: options.clock ?? systemClock,
      }),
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

export function createProposalLifecyclePorts(
  root: string,
  repository: string,
  evidencePath: string,
  environment: NodeJS.ProcessEnv = process.env,
  {
    signal,
    lifecycle,
  }: { readonly signal?: AbortSignal; readonly lifecycle?: ProposalLifecyclePort | undefined } = {},
): ReleaseLifecyclePorts {
  return {
    ...createProposalPorts(root, repository, evidencePath, environment, signal),
    lifecycle: lifecycle ?? createSourceProposalLifecyclePort(),
  };
}

export function createPublicationUseCasePorts(
  root: string,
  repository: string,
  evidencePath: string,
  environment: NodeJS.ProcessEnv = process.env,
  {
    signal,
    publication,
    publicationGit,
    authority,
  }: {
    readonly signal?: AbortSignal | undefined;
    readonly publication?: ReleasePublicationPort | undefined;
    readonly publicationGit?: ReleasePublicationGitPort | undefined;
    readonly authority?: ReleasePublicationAuthorityPort | undefined;
  } = {},
): ReleasePublicationUseCasePorts {
  return {
    ...createProposalPorts(root, repository, evidencePath, environment, signal),
    publication: publication ?? createSourcePublicationPort(),
    publicationGit: publicationGit ?? createSourcePublicationGitPort(root, repository),
    authority: authority ?? createSourcePublicationAuthorityPort(),
  };
}

export function createImageUseCasePorts(
  root: string,
  repository: string,
  evidencePath: string,
  environment: NodeJS.ProcessEnv = process.env,
  {
    signal,
    image,
    release,
    sourceGit,
  }: {
    readonly signal?: AbortSignal | undefined;
    readonly image?: ImagePublicationPort | undefined;
    readonly release?: ReleasePublicationPort | undefined;
    readonly sourceGit?: ReleasePublicationGitPort | undefined;
  } = {},
): PreparedImagePublicationPorts {
  return {
    ...createProposalPorts(root, repository, evidencePath, environment, signal),
    image: image ?? createUnsupportedImagePublicationPort(),
    release: release ?? createSourcePublicationPort(),
    sourceGit: sourceGit ?? createSourcePublicationGitPort(root, repository),
  };
}
