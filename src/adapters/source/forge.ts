import { isFullGitObjectId } from "../../domain/git/object-id.ts";
import type { ForgePort, ProbeResult } from "../../ports/doctor.ts";
import { readSourceResponse } from "./http.ts";

const defaultBaseUrl = "https://source.tanstack.com/api/v1/";
const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface SourceForgeOptions {
  readonly repository: string;
  readonly token?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly fetch?: typeof fetch;
  readonly pause?: (milliseconds: number) => Promise<unknown>;
}

function allowedProtocol(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

function safeApiEndpoint(url: URL): boolean {
  return (
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (url.pathname === "/api/v1" || url.pathname === "/api/v1/")
  );
}

function normalizeBaseUrl(value: string): string {
  const url = URL.parse(value);
  if (!url || !allowedProtocol(url) || !safeApiEndpoint(url))
    throw new Error(
      "Source base URL must be an HTTPS /api/v1 endpoint (loopback HTTP is allowed for local fixtures).",
    );
  return `${url.origin}/api/v1/`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel();
}

async function cancelUnauthorized(response: Response): Promise<boolean> {
  if (response.status !== 401 && response.status !== 403) return false;
  await cancelBody(response);
  return true;
}

type JsonRead = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

async function readJson(response: Response): Promise<JsonRead> {
  try {
    return { ok: true, value: await response.json() };
  } catch {
    return { ok: false };
  }
}

export function createSourceForgePort(options: SourceForgeOptions): ForgePort {
  if (!repositoryPattern.test(options.repository) || /[\r\n]/u.test(options.repository))
    throw new Error("Source repository must be an exact owner/name value.");
  const base = normalizeBaseUrl(options.baseUrl ?? defaultBaseUrl);
  const fetcher = options.fetch ?? fetch;
  const pause = options.pause;

  const request = (path: string) => {
    const url = base + path;
    return readSourceResponse(
      () =>
        fetcher(url, {
          method: "GET",
          headers: {
            accept: "application/json",
            ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
          },
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        }),
      pause === undefined ? {} : { pause },
    );
  };

  const read = async (path: string): Promise<ProbeResult<unknown>> => {
    let response: Response;
    try {
      response = await request(path);
    } catch {
      return { ok: false, reason: "unavailable" };
    }
    if (await cancelUnauthorized(response)) return { ok: false, reason: "unauthenticated" };
    if (!response.ok) {
      await cancelBody(response);
      return { ok: false, reason: "unavailable" };
    }
    const json = await readJson(response);
    return json.ok ? { ok: true, value: json.value } : { ok: false, reason: "unavailable" };
  };

  const repositoryPath = (repository: string) => {
    if (!repositoryPattern.test(repository) || /[\r\n]/u.test(repository))
      throw new Error("Source repository must be an exact owner/name value.");
    return `repos/${repository}`;
  };

  return {
    kind: "source",
    supported: true,
    readRepository: () => read(repositoryPath(options.repository)),
    readBranchRules: () => read(`${repositoryPath(options.repository)}/ci/rules`),
    readTagRules: () => read(`${repositoryPath(options.repository)}/tag-rules`),
    async readReleases() {
      const result = await read(`${repositoryPath(options.repository)}/releases?limit=100`);
      if (!result.ok) return result;
      if (isRecord(result.value) && Array.isArray(result.value.releases))
        return { ok: true, value: result.value.releases };
      return result;
    },
    async commitExists(
      repository: string,
      sha: string,
    ): Promise<ProbeResult<"exists" | "missing">> {
      if (!isFullGitObjectId(sha)) return { ok: false, reason: "unavailable" };
      let path: string;
      try {
        path = `${repositoryPath(repository)}/commits/${sha}`;
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      let response: Response;
      try {
        response = await request(path);
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      if (await cancelUnauthorized(response)) return { ok: false, reason: "unauthenticated" };
      if (response.status === 404) {
        await cancelBody(response);
        return { ok: true, value: "missing" };
      }
      if (!response.ok) {
        await cancelBody(response);
        return { ok: false, reason: "unavailable" };
      }
      const json = await readJson(response);
      if (json.ok && isRecord(json.value) && json.value.sha === sha)
        return { ok: true, value: "exists" };
      return { ok: false, reason: "unavailable" };
    },
    async commitTree(repository: string, sha: string): Promise<ProbeResult<string>> {
      if (!isFullGitObjectId(sha)) return { ok: false, reason: "unavailable" };
      let path: string;
      try {
        path = `${repositoryPath(repository)}/commits/${sha}`;
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      let response: Response;
      try {
        response = await request(path);
      } catch {
        return { ok: false, reason: "unavailable" };
      }
      if (await cancelUnauthorized(response)) return { ok: false, reason: "unauthenticated" };
      if (!response.ok) {
        await cancelBody(response);
        return { ok: false, reason: "unavailable" };
      }
      const json = await readJson(response);
      if (json.ok && isRecord(json.value) && isFullGitObjectId(json.value.tree))
        return { ok: true, value: json.value.tree };
      return { ok: false, reason: "unavailable" };
    },
  };
}
