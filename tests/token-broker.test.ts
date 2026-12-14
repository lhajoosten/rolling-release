import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createLocalJWKSet,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  jwtVerify,
  SignJWT,
} from "jose";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { mintInstallationToken } from "../src/broker/github.ts";
import { parseGrant } from "../src/broker/policy.ts";
import { issuer } from "../src/broker/protocol.ts";
import { tokenExchange } from "../src/broker/server.ts";

const origin = "https://release-broker.example";
const sha = "a".repeat(40);
const workflow = `owner/provider/.github/workflows/release-write-oidc.yaml@${sha}`;
const caller = "owner/consumer/.github/workflows/rolling-release.yaml@refs/heads/main";
const grant = parseGrant({
  operation: "rolling-release/propose",
  repositoryId: "123",
  ownerId: "456",
  repository: "owner/consumer",
  ref: "refs/heads/main",
  callerWorkflow: caller,
  jobWorkflow: workflow,
  jobSha: sha,
  events: ["push"],
  appId: "37",
  installationId: "48",
  permissions: { contents: "write", pull_requests: "write" },
});
const path = "/v1/token/rolling-release/propose";
const fakeToken = "ghs_synthetic_installation_access_token";
const claims = {
  repository_id: grant.repositoryId,
  repository_owner_id: grant.ownerId,
  repository: grant.repository,
  ref: grant.ref,
  ref_protected: "true",
  workflow_ref: caller,
  job_workflow_ref: workflow,
  job_workflow_sha: sha,
  event_name: "push",
  runner_environment: "github-hosted",
};

const signingKeys = generateKeyPair("RS256", { extractable: true });
const jwksForTests = signingKeys.then(async ({ publicKey }) =>
  createLocalJWKSet({ keys: [await exportJWK(publicKey)] }),
);
const jwks: JWTVerifyGetKey = async (...args) => (await jwksForTests)(...args);

async function assertion(
  overrides: JWTPayload = {},
  key?: Awaited<typeof signingKeys>["privateKey"],
) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    ...claims,
    iss: issuer,
    aud: origin + path,
    iat: now,
    nbf: now,
    exp: now + 240,
    ...overrides,
  };
  return await new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256" })
    .sign(key ?? (await signingKeys).privateKey);
}

void test("issues a no-store response using only the signed and configured repository grant", async () => {
  const exchange = tokenExchange(
    origin,
    [grant],
    async (selected) => {
      assert.equal(selected, grant);
      return fakeToken;
    },
    jwks,
  );
  const response = await exchange("POST", path, `Bearer ${await assertion()}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { token: fakeToken });
});

void test("only a signed, current token for this broker and operation can reach policy evaluation", async () => {
  const exchange = tokenExchange(
    origin,
    [grant],
    () => assert.fail("Unexpected token issuance"),
    jwks,
  );
  const wrongKey = (await generateKeyPair("RS256")).privateKey;
  const cases = [
    await assertion({}, wrongKey),
    await assertion({ exp: 1 }),
    await assertion({ nbf: 4_000_000_000 }),
    await assertion({ iss: "https://other.example" }),
    await assertion({ aud: "https://other.example" + path }),
  ];
  for (const token of cases)
    assert.equal((await exchange("POST", path, `Bearer ${token}`)).status, 401);
  assert.equal(
    (await exchange("POST", path.replace("propose", "publish"), `Bearer ${await assertion()}`))
      .status,
    401,
  );
});

void test("a valid token from a fork, untrusted event, or unapproved workflow is insufficient", async () => {
  const exchange = tokenExchange(
    origin,
    [grant],
    () => assert.fail("Unexpected token issuance"),
    jwks,
  );
  for (const [claim, value] of Object.entries({
    repository_id: "999",
    repository_owner_id: "999",
    repository: "other/consumer",
    workflow_ref: caller.replace("rolling-release", "other"),
    job_workflow_ref: workflow.replace("release-write", "other"),
    job_workflow_sha: "b".repeat(40),
    ref: "refs/heads/feature",
    ref_protected: "false",
    runner_environment: "self-hosted",
  })) {
    const response = await exchange("POST", path, `Bearer ${await assertion({ [claim]: value })}`);
    assert.equal(response.status, 403, claim);
  }
  for (const event_name of [
    "pull_request",
    "pull_request_target",
    "workflow_dispatch",
    "workflow_run",
  ]) {
    assert.equal(
      (await exchange("POST", path, `Bearer ${await assertion({ event_name })}`)).status,
      403,
      event_name,
    );
  }
});

void test("ambiguous grants and upstream failures do not return credentials or upstream errors", async () => {
  const auth = `Bearer ${await assertion()}`;
  const ambiguous = tokenExchange(
    origin,
    [grant, grant],
    () => assert.fail("Unexpected token issuance"),
    jwks,
  );
  assert.equal((await ambiguous("POST", path, auth)).status, 403);
  const exchange = tokenExchange(
    origin,
    [grant],
    () => {
      throw new Error(fakeToken);
    },
    jwks,
  );
  const response = await exchange("POST", path, auth);
  assert.equal(response.status, 502);
  assert.equal((await response.text()).includes(fakeToken), false);
});

void test("mints with the configured App identity and explicit repository and permissions", async () => {
  const { privateKey, publicKey } = await signingKeys;
  const result = await mintInstallationToken(
    grant,
    await exportPKCS8(privateKey),
    async (url, request) => {
      assert.equal(url, "https://api.github.com/app/installations/48/access_tokens");
      const headers = new Headers(request?.headers);
      const appJwt = headers.get("authorization")?.split(" ")[1];
      assert.ok(appJwt);
      const verified = await jwtVerify(appJwt, publicKey, { issuer: grant.appId });
      assert.ok(verified.payload.exp);
      assert.equal(request?.redirect, "error");
      assert.equal(
        request?.body,
        JSON.stringify({
          repository_ids: [123],
          permissions: { contents: "write", pull_requests: "write" },
        }),
      );
      return Response.json({ token: fakeToken }, { status: 201 });
    },
  );
  assert.equal(result, fakeToken);
});

void test("explicit grants cannot authorize a pull request event, broad scopes, or another repository's caller", () => {
  assert.throws(() => parseGrant({ ...grant, events: ["pull_request_target"] }), /events/);
  assert.throws(() => parseGrant({ ...grant, permissions: {} }), /explicit permissions/);
  assert.throws(
    () => parseGrant({ ...grant, permissions: { administration: "write" } }),
    /permission/,
  );
  assert.throws(
    () =>
      parseGrant({ ...grant, callerWorkflow: caller.replace("owner/consumer", "fork/consumer") }),
    /authorized repository/,
  );
});

void test("approval for an independent publisher cannot use the release App policy", async () => {
  const other = parseGrant({
    ...grant,
    operation: "lint-gate/check",
    appId: "68",
    installationId: "85",
    jobWorkflow: workflow.replace("/provider/", "/publisher/"),
    events: ["workflow_run"],
    permissions: { checks: "write" },
  });
  const publisherPath = "/v1/token/lint-gate/check";
  const exchange = tokenExchange(
    origin,
    [grant, other],
    async (selected) => {
      assert.equal(selected, other);
      return fakeToken;
    },
    jwks,
  );
  const options = { aud: origin + publisherPath, event_name: "workflow_run" };
  assert.equal(
    (await exchange("POST", publisherPath, `Bearer ${await assertion(options)}`)).status,
    403,
  );
  const approved = await assertion({ ...options, job_workflow_ref: other.jobWorkflow });
  assert.equal((await exchange("POST", publisherPath, `Bearer ${approved}`)).status, 200);
});
