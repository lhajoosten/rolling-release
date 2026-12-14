import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";
import { mintInstallationToken } from "./github.ts";
import { matchesGrant, operationPattern, parseGrant } from "./policy.ts";
import type { Grant } from "./policy.ts";
import { brokerOrigin, issuer, tokenPath } from "./protocol.ts";

const githubKeys = createRemoteJWKSet(new URL("/.well-known/jwks", issuer));

function reply(status: number, body: object): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export function tokenExchange(
  origin: string,
  grants: readonly Grant[],
  mint: (grant: Grant) => Promise<string>,
  keys: JWTVerifyGetKey = githubKeys,
) {
  const audienceOrigin = brokerOrigin(origin);
  return async (method: string, path: string, authorization: string): Promise<Response> => {
    const operation = path.slice(tokenPath.length);
    if (method !== "POST" || !path.startsWith(tokenPath) || !operationPattern.test(operation)) {
      return reply(404, { error: "Unknown token endpoint." });
    }

    const bearer = /^Bearer ([A-Za-z0-9_.-]{1,12000})$/.exec(authorization)?.[1];
    if (!bearer) return reply(401, { error: "GitHub Actions OIDC token required." });

    const verified = await jwtVerify(bearer, keys, {
      issuer,
      audience: audienceOrigin + path,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "nbf"],
      maxTokenAge: "5m",
      clockTolerance: 5,
    }).catch(() => undefined);
    if (!verified) return reply(401, { error: "GitHub Actions OIDC token rejected." });

    const matches = grants.filter((grant) => matchesGrant(grant, operation, verified.payload));
    const [grant] = matches;
    if (matches.length !== 1 || !grant) {
      return reply(403, { error: "No unique grant for this repository, workflow and operation." });
    }

    try {
      return reply(200, { token: await mint(grant) });
    } catch {
      return reply(502, { error: "GitHub App token issuance failed." });
    }
  };
}

async function serve(
  exchange: ReturnType<typeof tokenExchange>,
  req: IncomingMessage,
  res: ServerResponse,
) {
  const response = await exchange(req.method ?? "", req.url ?? "", req.headers.authorization ?? "");
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
}

function start() {
  const configured: unknown = JSON.parse(process.env.BROKER_GRANTS ?? "null");
  if (!Array.isArray(configured) || configured.length === 0) {
    throw new Error("Configure at least one broker grant in BROKER_GRANTS.");
  }
  const grants = configured.map(parseGrant);
  const keys = new Map<string, string>();
  for (const { appId } of grants) {
    const key = process.env[`BROKER_APP_KEY_${appId}`];
    if (!key) throw new Error(`Missing private key for configured App ${appId}.`);
    keys.set(appId, key);
  }
  const exchange = tokenExchange(process.env.BROKER_ORIGIN ?? "", grants, (grant) => {
    const key = keys.get(grant.appId);
    if (!key) throw new Error("No private key for the authorized App.");
    return mintInstallationToken(grant, key);
  });
  const port = Number(process.env.PORT ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid broker port.");
  createServer({ requestTimeout: 15_000 }, (req, res) => {
    void serve(exchange, req, res).catch(() => res.writeHead(500).end());
  }).listen(port);
}

if (import.meta.main) start();
