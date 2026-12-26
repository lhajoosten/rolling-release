import { isFullGitObjectId } from "../git.ts";
import { repoName } from "../controller/remote.ts";

const api = "https://source.tanstack.com/api/v1/";

export function sourceObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid Source response");
  return Object.fromEntries(Object.entries(raw));
}

export function sourceNumber(raw: unknown): number {
  const number = typeof raw === "string" && /^[1-9]\d*$/u.test(raw) ? Number(raw) : raw;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1)
    throw new Error("Invalid Source pull request number");
  return number;
}

export function mergedPull(raw: unknown, expected: number) {
  const pull = sourceObject(raw);
  if (
    pull.number !== expected ||
    pull.state !== "merged" ||
    pull.base !== "main" ||
    !isFullGitObjectId(pull.baseSha) ||
    !isFullGitObjectId(pull.headSha) ||
    !isFullGitObjectId(pull.mergeCommitSha) ||
    typeof pull.mergedBy !== "string" ||
    !pull.mergedBy ||
    typeof pull.mergedAt !== "number" ||
    !Number.isSafeInteger(pull.mergedAt) ||
    pull.mergedAt < 1 ||
    typeof pull.title !== "string" ||
    typeof pull.body !== "string" ||
    typeof pull.head !== "string" ||
    !pull.head ||
    !(pull.author === null || typeof pull.author === "string")
  )
    throw new Error("Missing or unsupported merged Source pull request #" + expected);
  return {
    number: expected,
    title: pull.title,
    body: pull.body,
    author: pull.author,
    mergedBy: pull.mergedBy,
    headRef: pull.head,
    headRepository: pull.headRepo,
    parent: pull.baseSha,
    head: pull.headSha,
    landing: pull.mergeCommitSha,
  };
}

class SourceReadError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(
      status === 401 || status === 403
        ? "Source refused installation access (" + status + ")"
        : "Source request failed (" + status + ")",
    );
    this.status = status;
  }
}

export class SourceReader {
  readonly repository: string;
  readonly #install: string;
  readonly #secret: string;
  readonly #fetch: typeof fetch;
  #token: Promise<{ token: string; expiresAt: number }> | undefined;

  constructor(repository: string, install: string, secret: string, request: typeof fetch = fetch) {
    this.repository = repoName(repository);
    if (!/^[\w-]{1,128}$/u.test(install) || !secret)
      throw new Error("Source requires an installation ID and app secret");
    this.#install = install;
    this.#secret = secret;
    this.#fetch = request;
  }

  async #request(path: string, token: string, method: "GET" | "POST"): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.#fetch(api + path, {
          method,
          headers: { authorization: "Bearer " + token, accept: "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        throw new Error("Source transport failed");
      }
      if (response.ok)
        return response.json().catch(() => {
          throw new Error("Invalid Source JSON response");
        });
      // Only replay reads, with a bounded delay. A long rate-limit reset needs a later run.
      const delay = response.headers.get("retry-after");
      const seconds = delay === null ? 0 : /^\d+$/u.test(delay) ? Number(delay) : Infinity;
      if (
        method !== "GET" ||
        attempt >= 2 ||
        seconds > 2 ||
        ![429, 502, 503, 504].includes(response.status)
      )
        throw new SourceReadError(response.status);
      await response.body?.cancel();
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(seconds * 1000, 100 * 2 ** attempt)),
      );
    }
  }

  async #mint() {
    const raw = sourceObject(
      await this.#request("app/installs/" + this.#install + "/token", this.#secret, "POST"),
    );
    const expiresAt =
      typeof raw.expiresAt === "number"
        ? raw.expiresAt
        : typeof raw.expiresAt === "string"
          ? Date.parse(raw.expiresAt)
          : NaN;
    if (
      typeof raw.token !== "string" ||
      !raw.token ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now() + 30_000 ||
      !Array.isArray(raw.actions) ||
      raw.actions.length !== 2 ||
      !raw.actions.includes("pulls:read") ||
      !raw.actions.includes("contents:read") ||
      !Array.isArray(raw.repos) ||
      raw.repos.length !== 1 ||
      raw.repos[0] !== this.repository
    )
      throw new Error(
        "Source installation token does not match the selected repository and read permissions",
      );
    return { token: raw.token, expiresAt };
  }

  async #credential() {
    const pending = (this.#token ??= this.#mint());
    try {
      const credential = await pending;
      if (credential.expiresAt > Date.now() + 30_000) return pending;
    } catch (error) {
      if (this.#token === pending) this.#token = undefined;
      throw error;
    }
    if (this.#token === pending) this.#token = this.#mint();
    return this.#token;
  }

  async #read(path: string) {
    const request = (token: string) =>
      this.#request("repos/" + this.repository + "/" + path, token, "GET");
    const credential = await this.#credential();
    try {
      return await request(credential.token);
    } catch (error) {
      if (!(error instanceof SourceReadError) || error.status !== 401) throw error;
      if ((await this.#token) === credential) this.#token = undefined;
      return request((await this.#credential()).token);
    }
  }

  async pull(number: number) {
    return mergedPull(await this.#read("pulls/" + sourceNumber(number)), number);
  }

  async release(tag: string) {
    if (!/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(tag))
      throw new Error("Expected a stable Source release tag");
    try {
      const raw = sourceObject(await this.#read("releases/tags/" + tag));
      if (
        raw.tag !== tag ||
        !isFullGitObjectId(raw.targetOid) ||
        typeof raw.name !== "string" ||
        typeof raw.body !== "string" ||
        typeof raw.draft !== "boolean" ||
        typeof raw.prerelease !== "boolean" ||
        !Array.isArray(raw.files)
      )
        throw new Error("Invalid Source release response");
      return {
        tag,
        target: raw.targetOid,
        name: raw.name,
        body: raw.body,
        draft: raw.draft,
        prerelease: raw.prerelease,
        fileCount: raw.files.length,
      };
    } catch (error) {
      if (error instanceof SourceReadError && error.status === 404) return null;
      throw error;
    }
  }
}
