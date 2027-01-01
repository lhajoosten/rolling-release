import { rollingReleaseApp } from "../domain/release/publication.ts";
import { attachOriginals } from "../adapters/source/originals.ts";
import { createAzureForgePort } from "../adapters/ado/forge.ts";
import {
  createAzureReleasePublicationPort,
  type AzurePublicationOptions,
} from "../adapters/ado/universal-release.ts";
import { parseUniqueJson } from "../domain/config/unique-json.ts";
import { readFile } from "node:fs/promises";

import { collectReleaseEvidence } from "../application/collect-release-evidence.ts";
import type { MigrationPorts } from "../application/migration.ts";
import { createCiPort } from "../adapters/ci.ts";
import { systemClock } from "../adapters/clock.ts";
import { createGitPort } from "../adapters/git.ts";
import { createGithubForgePort } from "../adapters/github/forge.ts";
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
import type { ReleasePlanProvider } from "../domain/release-plan/model.ts";
import type { ReleaseProposalPorts } from "../ports/proposal.ts";
import type { ProposalLifecyclePort, ReleaseLifecyclePorts } from "../ports/lifecycle.ts";
import type {
  ReleasePublicationAuthorityPort,
  ReleasePublicationGitPort,
  ReleasePublicationPort,
  ReleasePublicationProviderPorts,
  ReleasePublicationUseCasePorts,
} from "../ports/publication.ts";

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}

export function configuredRepository(
  explicit: string | undefined,
  environment: NodeJS.ProcessEnv,
  provider = configuredProvider(environment),
): string | undefined {
  const explicitRepository = nonEmpty(explicit) ?? nonEmpty(environment.ROLLING_RELEASE_REPOSITORY);
  if (explicitRepository !== undefined) return explicitRepository;
  if (provider === "ado") return undefined;
  if (provider === "github") {
    return nonEmpty(environment.GITHUB_REPOSITORY);
  }
  return nonEmpty(environment.TSS_REPO) ?? nonEmpty(environment.ROLLING_RELEASE_SOURCE_REPOSITORY);
}

export function configuredProvider(environment: NodeJS.ProcessEnv): ReleasePlanProvider | null {
  const explicit = nonEmpty(environment.ROLLING_RELEASE_PROVIDER);
  if (explicit === "ado" || explicit === "azure") return "ado";
  if (explicit !== undefined) {
    if (explicit === "source" || explicit === "github") return explicit;
    return null;
  }
  if (
    environment.GITHUB_ACTIONS === "true" &&
    nonEmpty(environment.GITHUB_REPOSITORY) !== undefined
  )
    return "github";
  return "source";
}

function githubOptions(repository: string, environment: NodeJS.ProcessEnv) {
  return {
    repository,
    token: nonEmpty(environment.GITHUB_TOKEN) ?? nonEmpty(environment.GH_TOKEN),
    baseUrl: nonEmpty(environment.GITHUB_API_URL),
  };
}
export function createDoctorPorts(
  root: string,
  repository: string,
  environment: NodeJS.ProcessEnv,
): DoctorPorts {
  const provider = configuredProvider(environment);
  if (provider === null || provider === "ado")
    throw new Error("This command requires Source or GitHub");
  const forge =
    provider === "github"
      ? createGithubForgePort({
          ...githubOptions(repository, environment),
        })
      : createSourceForgePort({
          repository,
          token: nonEmpty(environment.TSS_TOKEN),
          baseUrl: nonEmpty(environment.TSS_FORGE_URL),
        });
  return {
    repository,
    provider,
    workspace: createWorkspacePort(root),
    git: createGitPort(root),
    forge,
    ci: createCiPort(environment),
    registry: createRegistryPort({ environment }),
    clock: systemClock,
  };
}

export function createPlanPorts(
  root: string,
  repository: string,
  evidencePath: string,
  environment: NodeJS.ProcessEnv = {},
): ReleasePlanPorts {
  return {
    repository,
    provider: configuredProvider(environment) ?? "source",
    providerSelected: Boolean(
      environment.ROLLING_RELEASE_PROVIDER || environment.GITHUB_ACTIONS === "true",
    ),
    git: createReleaseGitPort(root),
    readEvidence: async () =>
      attachOriginals(
        parseUniqueJson(await readFile(evidencePath, "utf8")),
        environment.ROLLING_RELEASE_SOURCE_CAPTURES,
      ),
  };
}

export interface LivePlanCompositionOptions {
  readonly fetch?: typeof fetch;
  readonly clock?: Clock;
  readonly provider?: ReleasePlanProvider;
}

function planForge(
  provider: ReleasePlanProvider,
  repository: string,
  environment: NodeJS.ProcessEnv,
  options: LivePlanCompositionOptions,
) {
  return provider === "ado"
    ? createAzureForgePort({
        repository,
        projectId: environment.ROLLING_RELEASE_AZURE_PROJECT_ID ?? "",
        repositoryId: environment.ROLLING_RELEASE_AZURE_REPOSITORY_ID ?? "",
        token: nonEmpty(environment.SYSTEM_ACCESSTOKEN),
        fetch: options.fetch,
      })
    : provider === "github"
      ? createGithubForgePort({
          ...githubOptions(repository, environment),
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        })
      : createSourceForgePort({
          budgetMs: 180_000,
          repository,
          token: nonEmpty(environment.TSS_READ_TOKEN),
          baseUrl: nonEmpty(environment.TSS_FORGE_URL),
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        });
}

export function createLivePlanPorts(
  root: string,
  repository: string,
  environment: NodeJS.ProcessEnv,
  options: LivePlanCompositionOptions = {},
): ReleasePlanPorts {
  const git = createReleaseGitPort(root);
  const provider = options.provider ?? configuredProvider(environment);
  if (provider === null) throw new Error("Unknown provider");
  const forge = planForge(provider, repository, environment, options);
  return {
    repository,
    provider,
    git,
    liveEvidence: true,
    readEvidence: async () =>
      attachOriginals(
        await collectReleaseEvidence({
          repository,
          git,
          forge,
          clock: options.clock ?? systemClock,
        }),
        environment.ROLLING_RELEASE_SOURCE_CAPTURES,
      ),
  };
}

export interface MigrationCompositionOptions {
  readonly startSha?: string | undefined;
  readonly mappings?: unknown;
  readonly observation?: unknown;
  readonly proposalNumber?: number | undefined;
  readonly fetch?: typeof fetch;
}

export function createMigrationPorts(
  root: string,
  repository: string,
  environment: NodeJS.ProcessEnv,
  options: MigrationCompositionOptions = {},
): MigrationPorts {
  const provider = configuredProvider(environment);
  if (provider === null || provider === "ado")
    throw new Error("This command requires Source or GitHub");
  const { fetch: fetcher, ...migrationOptions } = options;
  const forge =
    provider === "github"
      ? createGithubForgePort({
          repository,
          token: nonEmpty(environment.GITHUB_TOKEN) ?? nonEmpty(environment.GH_TOKEN),
          baseUrl: nonEmpty(environment.GITHUB_API_URL),
          ...(fetcher === undefined ? {} : { fetch: fetcher }),
        })
      : createSourceForgePort({
          repository,
          token: nonEmpty(environment.TSS_TOKEN),
          baseUrl: nonEmpty(environment.TSS_FORGE_URL),
          ...(fetcher === undefined ? {} : { fetch: fetcher }),
        });
  return {
    repository,
    provider,
    git: createReleaseGitPort(root),
    workspace: createWorkspacePort(root),
    forge,
    ...migrationOptions,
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
    ...createPlanPorts(root, repository, evidencePath, environment),
    proposal: createProposalPort(root, {
      environment,
      signal,
      ...(environment.ROLLING_RELEASE_PROVIDER === "github" &&
      environment.RR_CANARY_TOKEN &&
      repository === "lhajoosten/rr-v2-qualification"
        ? { commitIdentity: rollingReleaseApp }
        : {}),
    }),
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

/**
 * Build the ADO publication bundle only when its caller supplies the provider-native
 * authority and repository Git corroboration ports. The CLI never synthesizes authority.
 */
export function createAdoPublicationProviderPorts(
  options: AzurePublicationOptions,
  authority: ReleasePublicationAuthorityPort,
  publicationGit: ReleasePublicationGitPort,
): ReleasePublicationProviderPorts {
  return {
    publication: createAzureReleasePublicationPort(options),
    publicationGit,
    authority,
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
    provider = configuredProvider(environment) ?? "source",
    adoPublication,
  }: {
    readonly signal?: AbortSignal | undefined;
    readonly publication?: ReleasePublicationPort | undefined;
    readonly publicationGit?: ReleasePublicationGitPort | undefined;
    readonly authority?: ReleasePublicationAuthorityPort | undefined;
    readonly provider?: ReleasePlanProvider;
    readonly adoPublication?: ReleasePublicationProviderPorts | undefined;
  } = {},
): ReleasePublicationUseCasePorts {
  const proposalPorts = createProposalPorts(root, repository, evidencePath, environment, signal);
  if (provider === "ado") {
    return {
      ...proposalPorts,
      ...(adoPublication ?? {
        publication: createSourcePublicationPort(),
        publicationGit: createSourcePublicationGitPort(root, repository),
        authority: createSourcePublicationAuthorityPort(),
      }),
    };
  }
  return {
    ...proposalPorts,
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
