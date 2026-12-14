import { sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { object } from "../controller/remote.ts";
import type { Merge } from "./webhook.ts";

type Access = "read" | "write";

function appJwt(appId: string, key: KeyObject) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from('{"alg":"RS256","typ":"JWT"}').toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ iss: appId, iat: now - 60, exp: now + 480 }),
  ).toString("base64url");
  const input = header + "." + payload;
  return input + "." + sign("RSA-SHA256", Buffer.from(input), key).toString("base64url");
}

export class InstallationAuth {
  readonly #appId: string;
  readonly #key: KeyObject;
  readonly #request: typeof fetch;

  constructor(appId: string, key: KeyObject, request: typeof fetch = fetch) {
    this.#appId = appId;
    this.#key = key;
    this.#request = request;
  }

  async issue(merge: Merge, contents: Access, pullRequests: Access) {
    const response = await this.#request(
      `https://api.github.com/app/installations/${merge.installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + appJwt(this.#appId, this.#key),
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({
          repository_ids: [merge.repositoryId],
          permissions: { contents, pull_requests: pullRequests },
        }),
      },
    );
    if (response.status !== 201) {
      await response.body?.cancel();
      throw new Error(`GitHub rejected the installation token (HTTP ${response.status}).`);
    }
    const token = object(await response.json()).token;
    if (typeof token !== "string" || !/^ghs_[A-Za-z0-9._-]{20,8192}$/u.test(token)) {
      throw new Error("Invalid GitHub installation token response.");
    }
    return token;
  }

  async revoke(token: string) {
    const response = await this.#request("https://api.github.com/installation/token", {
      method: "DELETE",
      headers: { Authorization: "Bearer " + token, "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 204) {
      await response.body?.cancel();
      throw new Error("GitHub did not revoke the installation token.");
    }
  }

  async withToken(
    merge: Merge,
    contents: Access,
    prs: Access,
    run: (token: string) => Promise<void>,
  ) {
    const token = await this.issue(merge, contents, prs);
    try {
      await run(token);
    } finally {
      await this.revoke(token).catch(() => console.warn("Installation token revocation failed."));
    }
  }
}
