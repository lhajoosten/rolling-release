import { importPKCS8, SignJWT } from "jose";
import { createPrivateKey } from "node:crypto";
import type { Grant } from "./policy.ts";
import { githubApi, installationToken } from "./protocol.ts";

export async function mintInstallationToken(
  grant: Grant,
  privateKey: string,
  request: typeof fetch = fetch,
): Promise<string> {
  const pem = createPrivateKey(privateKey).export({ type: "pkcs8", format: "pem" });
  const key = await importPKCS8(pem, "RS256");
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(grant.appId)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 480)
    .sign(key);

  const response = await request(
    `${githubApi}/app/installations/${grant.installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${jwt}`,
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({
        repository_ids: [Number(grant.repositoryId)],
        permissions: grant.permissions,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (response.status !== 201) {
    throw new Error(`GitHub rejected the installation token request (HTTP ${response.status}).`);
  }
  return installationToken(await response.json());
}
