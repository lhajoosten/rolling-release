import type { RegistryProbe } from "../domain/doctor/model.ts";
import type { RegistryPort } from "../ports/doctor.ts";

const destinationPattern = /^\/[a-z0-9]+(?:(?:[._/]|__|-+)[a-z0-9]+)*$/u;
const authorizationPattern = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+ [^\r\n]+$/u;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface RegistryAdapterOptions {
  readonly environment: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

function configuredDestination(environment: NodeJS.ProcessEnv): string | undefined {
  const value =
    environment.ROLLING_RELEASE_REGISTRY_REPOSITORY ??
    environment.ROLLING_RELEASE_SOURCE_OCI_REPOSITORY;
  return value === undefined || value === "" ? undefined : value;
}

function configuredAuthorization(
  environment: NodeJS.ProcessEnv,
  destination: string | undefined,
): string | undefined {
  const explicit = environment.ROLLING_RELEASE_REGISTRY_AUTHORIZATION;
  const legacy = environment.ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION;
  const value =
    destination === environment.ROLLING_RELEASE_REGISTRY_REPOSITORY && explicit !== undefined
      ? explicit
      : legacy;
  if (value === undefined || value === "" || !authorizationPattern.test(value)) return undefined;
  return value;
}

function allowedRegistryProtocol(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

function unsafeRegistryEndpoint(url: URL): boolean {
  return Boolean(url.username || url.password || url.search || url.hash);
}

function validateDestination(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!allowedRegistryProtocol(url) || unsafeRegistryEndpoint(url)) return null;
  if (!destinationPattern.test(url.pathname)) return null;
  return url.href === value ? value : null;
}

export function createRegistryPort(options: RegistryAdapterOptions): RegistryPort {
  const fetcher = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5_000;

  return {
    async probe(
      publishImage: boolean,
      probeOptions?: { readonly credentialFree?: boolean },
    ): Promise<RegistryProbe> {
      if (!publishImage)
        return {
          enabled: false,
          status: "disabled",
          repository: null,
          credentialPresent: false,
        };

      const destination = configuredDestination(options.environment);
      const authorization =
        probeOptions?.credentialFree === true
          ? undefined
          : configuredAuthorization(options.environment, destination);
      const credentialPresent = authorization !== undefined;
      if (destination === undefined)
        return { enabled: true, status: "unconfigured", repository: null, credentialPresent };
      const repository = validateDestination(destination);
      if (repository === null)
        return { enabled: true, status: "invalid", repository: null, credentialPresent };
      if (authorization === undefined)
        return {
          enabled: true,
          status: "credentials-missing",
          repository,
          credentialPresent: false,
        };

      const url = new URL(repository);
      try {
        const response = await fetcher(`${url.origin}/v2/`, {
          method: "GET",
          headers: { authorization, accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        });
        await response.body?.cancel();
        if (response.status === 200)
          return { enabled: true, status: "ready", repository, credentialPresent: true };
        if (response.status === 401 || response.status === 403)
          return {
            enabled: true,
            status: "unauthorized",
            repository,
            credentialPresent: true,
          };
        return { enabled: true, status: "unreachable", repository, credentialPresent: true };
      } catch {
        return { enabled: true, status: "unreachable", repository, credentialPresent: true };
      }
    },
  };
}
