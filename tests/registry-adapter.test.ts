import assert from "node:assert/strict";
import test from "node:test";
import { createRegistryPort } from "../src/adapters/registry.ts";

const destination = "https://registry.example.test/team/widget";
const authorization = "Basic ZmFrZTpmaXh0dXJl";

void test("Given image publication disabled, When probing, Then no configuration or network is read", async () => {
  let calls = 0;
  const port = createRegistryPort({
    environment: {
      ROLLING_RELEASE_REGISTRY_REPOSITORY: destination,
      ROLLING_RELEASE_REGISTRY_AUTHORIZATION: authorization,
    },
    fetch: async () => {
      calls++;
      return new Response(null, { status: 200 });
    },
  });

  assert.deepEqual(await port.probe(false), {
    enabled: false,
    status: "disabled",
    repository: null,
    credentialPresent: false,
  });
  assert.equal(calls, 0);
});

void test("Given incomplete registry configuration, When probing, Then exact statuses are returned without secrets", async () => {
  let calls = 0;
  const fetch: typeof globalThis.fetch = async () => {
    calls++;
    return new Response(null, { status: 200 });
  };

  assert.deepEqual(await createRegistryPort({ environment: {}, fetch }).probe(true), {
    enabled: true,
    status: "unconfigured",
    repository: null,
    credentialPresent: false,
  });
  assert.deepEqual(
    await createRegistryPort({
      environment: { ROLLING_RELEASE_REGISTRY_REPOSITORY: destination },
      fetch,
    }).probe(true),
    {
      enabled: true,
      status: "credentials-missing",
      repository: destination,
      credentialPresent: false,
    },
  );
  const malformedCredential = await createRegistryPort({
    environment: {
      ROLLING_RELEASE_REGISTRY_REPOSITORY: destination,
      ROLLING_RELEASE_REGISTRY_AUTHORIZATION: "Basic token\r\nInjected: yes",
    },
    fetch,
  }).probe(true);
  assert.deepEqual(malformedCredential, {
    enabled: true,
    status: "credentials-missing",
    repository: destination,
    credentialPresent: false,
  });
  assert.doesNotMatch(JSON.stringify(malformedCredential), /Injected|token/u);
  assert.equal(calls, 0);
});

void test("Given invalid registry destinations, When probing, Then configuration is invalid", async () => {
  for (const invalid of [
    "http://registry.example.test/team/widget",
    "https://user:secret@registry.example.test/team/widget",
    "https://registry.example.test/team/widget?query=1",
    "https://registry.example.test/team/widget#fragment",
    "https://registry.example.test/",
    "https://registry.example.test/Team/Widget",
    "not-a-url",
  ]) {
    const result = await createRegistryPort({
      environment: {
        ROLLING_RELEASE_REGISTRY_REPOSITORY: invalid,
        ROLLING_RELEASE_REGISTRY_AUTHORIZATION: authorization,
      },
    }).probe(true);
    assert.deepEqual(
      result,
      { enabled: true, status: "invalid", repository: null, credentialPresent: true },
      invalid,
    );
  }
});

void test("Given configured registry credentials, When probing, Then GET /v2/ maps ready, unauthorized and unreachable", async () => {
  const requests: {
    url: string;
    method: string;
    authorization: string | null;
    redirect?: RequestRedirect | undefined;
  }[] = [];
  let status = 200;
  let fail = false;
  const port = createRegistryPort({
    environment: {
      ROLLING_RELEASE_REGISTRY_REPOSITORY: destination,
      ROLLING_RELEASE_REGISTRY_AUTHORIZATION: authorization,
    },
    fetch: async (input, init) => {
      requests.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? "GET",
        authorization: new Headers(init?.headers).get("authorization"),
        redirect: init?.redirect,
      });
      if (fail) throw new TypeError("network failed");
      return new Response(null, { status });
    },
  });

  assert.equal((await port.probe(true)).status, "ready");
  status = 401;
  assert.equal((await port.probe(true)).status, "unauthorized");
  status = 403;
  assert.equal((await port.probe(true)).status, "unauthorized");
  status = 503;
  assert.equal((await port.probe(true)).status, "unreachable");
  fail = true;
  assert.equal((await port.probe(true)).status, "unreachable");

  assert.equal(requests[0]?.url, "https://registry.example.test/v2/");
  assert.equal(requests[0]?.method, "GET");
  assert.equal(requests[0]?.authorization, authorization);
  assert.equal(requests[0]?.redirect, "error");
  assert.ok(requests.every((request) => request.method === "GET"));
});

void test("Given legacy Source OCI settings, When probing, Then each destination uses only its own authorization", async () => {
  const legacyAuth = "Basic bGVnYWN5OnNlY3JldA";
  const port = createRegistryPort({
    environment: {
      ROLLING_RELEASE_SOURCE_OCI_REPOSITORY: "https://legacy.example.test/team/legacy",
      ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: legacyAuth,
      ROLLING_RELEASE_REGISTRY_REPOSITORY: destination,
      ROLLING_RELEASE_REGISTRY_AUTHORIZATION: authorization,
    },
    fetch: async () => new Response(null, { status: 200 }),
  });
  const result = await port.probe(true);
  assert.equal(result.status, "ready");
  assert.equal(result.repository, destination);

  const noRegistryAuth = await createRegistryPort({
    environment: {
      ROLLING_RELEASE_SOURCE_OCI_REPOSITORY: "https://legacy.example.test/team/legacy",
      ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: legacyAuth,
      ROLLING_RELEASE_REGISTRY_REPOSITORY: destination,
    },
    fetch: async () => {
      throw new Error("must not fetch a destination without its own credentials");
    },
  }).probe(true);
  assert.equal(noRegistryAuth.status, "credentials-missing");

  const legacyPort = createRegistryPort({
    environment: {
      ROLLING_RELEASE_SOURCE_OCI_REPOSITORY: "https://legacy.example.test/team/legacy",
      ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: legacyAuth,
    },
    fetch: async () => new Response(null, { status: 200 }),
  });
  const legacy = await legacyPort.probe(true);
  assert.equal(legacy.status, "ready");
  assert.equal(legacy.repository, "https://legacy.example.test/team/legacy");
});

void test("Given configured credentials, When probing credential-free, Then no authorization is read, no network is used and the destination stays unverified", async () => {
  let calls = 0;
  const port = createRegistryPort({
    environment: {
      ROLLING_RELEASE_REGISTRY_REPOSITORY: destination,
      ROLLING_RELEASE_REGISTRY_AUTHORIZATION: authorization,
      ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION: authorization,
    },
    fetch: async () => {
      calls++;
      return new Response(null, { status: 200 });
    },
  });

  assert.deepEqual(await port.probe(true, { credentialFree: true }), {
    enabled: true,
    status: "unverified",
    repository: destination,
    credentialPresent: false,
  });
  assert.equal(calls, 0);
});
