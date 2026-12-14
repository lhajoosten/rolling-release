import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import {
  brokerOrigin,
  githubApi,
  installationToken,
  issuer,
  record,
  tokenPath,
} from "../src/broker/protocol.ts";

function readOperation(): string {
  const operation = process.env.RELEASE_OPERATION;
  if (
    operation === "propose" ||
    operation === "refresh" ||
    operation === "promote" ||
    operation === "publish"
  ) {
    return operation;
  }
  throw new Error("Unknown release operation.");
}

async function obtainToken(endpoint: string, oidcUrl: string, oidcSecret: string): Promise<string> {
  const url = new URL(oidcUrl);
  // GitHub supplies the request endpoint, which may be on a runner-specific host.
  if (url.protocol !== "https:" || !oidcSecret)
    throw new Error("GitHub Actions OIDC is unavailable.");
  url.searchParams.set("audience", endpoint);

  const request = await fetch(url, {
    headers: { authorization: `Bearer ${oidcSecret}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!request.ok) throw new Error(`GitHub Actions OIDC request failed (HTTP ${request.status}).`);
  const assertion = record(await request.json()).value;
  if (typeof assertion !== "string" || !/^[A-Za-z0-9_.-]{1,12000}$/.test(assertion)) {
    throw new Error(`Invalid OIDC response from ${issuer}.`);
  }

  const exchange = await fetch(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${assertion}` },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!exchange.ok)
    throw new Error(`Release token broker rejected the exchange (HTTP ${exchange.status}).`);
  return installationToken(await exchange.json());
}

async function revoke(token: string): Promise<void> {
  const response = await fetch(`${githubApi}/installation/token`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 204) throw new Error("GitHub did not revoke the installation token.");
}

async function main() {
  const command = readOperation();
  const endpoint =
    brokerOrigin(process.env.RELEASE_BROKER_ORIGIN ?? "") +
    tokenPath +
    "rolling-release/" +
    command;
  const {
    ACTIONS_ID_TOKEN_REQUEST_URL: oidcUrl = "",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: oidcSecret = "",
    ...childEnv
  } = process.env;
  const runtime = resolve(process.env.GITHUB_WORKSPACE ?? ".", "tool/dist/src/cli.js");
  const token = await obtainToken(endpoint, oidcUrl, oidcSecret);
  console.log(`::add-mask::${token}`);

  try {
    const run = spawnSync(process.execPath, [runtime, command], {
      env: { ...childEnv, GH_TOKEN: token, GITHUB_TOKEN: token },
      stdio: "inherit",
    });
    if (run.error) throw run.error;
    process.exitCode = run.status ?? 1;
  } finally {
    await revoke(token).catch(() => {
      console.error("::warning::Could not revoke the release token. It will expire on GitHub.");
    });
  }
}

await main().catch((error: unknown) => {
  // Avoid logging nested fetch causes, which can include response or request details.
  console.error(error instanceof Error ? error.message : "Release token exchange failed.");
  process.exitCode = 1;
});
