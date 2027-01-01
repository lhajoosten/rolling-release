import assert from "node:assert/strict";
import test from "node:test";

import {
  createAzureReleasePublicationPort,
  createAzureUniversalPackageTransport,
  type AzurePublicationOptions,
  type AzureUniversalPackageTransport,
} from "../src/adapters/ado/universal-release.ts";
import type { ReleaseReleaseRequest, ReleaseTagRequest } from "../src/ports/publication.ts";

const projectId = "11111111-2222-3333-4444-555555555555";
const repositoryId = "66666666-7777-8888-9999-aaaaaaaaaaaa";
const feedId = "77777777-8888-9999-aaaa-bbbbbbbbbbbb";
const serviceId = "01234567-0123-0123-0123-012345678901";
const target = "a".repeat(40);
const repository = "acme/project/widget";
const tagRequest: ReleaseTagRequest = {
  repository,
  tag: "v2.0.0",
  targetOid: target,
  idempotencyKey: "sha256:" + "1".repeat(64),
};
const releaseRequest: ReleaseReleaseRequest = {
  repository,
  tag: "v2.0.0",
  name: "v2.0.0",
  body: "Reviewed release notes.\n",
  targetOid: target,
  expectedReleaseId: "proposal-123",
  idempotencyKey: "sha256:" + "2".repeat(64),
};

function options(
  fetcher: typeof fetch,
  packages: AzureUniversalPackageTransport,
  expected = serviceId,
): AzurePublicationOptions {
  return {
    organization: "acme",
    project: "project",
    projectId,
    repositoryId,
    repository,
    feedId,
    packageName: "rolling-release-release",
    expectedBuildServiceId: expected,
    accessToken: "synthetic-test-token",
    fetch: fetcher,
    packages,
  };
}

function fixture(
  identity = serviceId,
  initialTag: string | null = null,
  packages?: AzureUniversalPackageTransport,
) {
  let tag = initialTag;
  let tagWrites = 0;
  const calls: Array<{ method: string; url: string; body: string | null }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    calls.push({
      method,
      url,
      body: typeof init?.body === "string" ? init.body : null,
    });
    if (url.includes("/_apis/connectionData"))
      return Response.json({ authenticatedUser: { id: identity } });
    if (url.includes("/_apis/git/repositories/") && url.includes("/refs?") && method === "GET")
      return Response.json({
        count: tag === null ? 0 : 1,
        value:
          tag === null ? [] : [{ name: "refs/tags/v2.0.0", objectId: tag, peeledObjectId: tag }],
      });
    if (url.endsWith("/refs?api-version=7.1") && method === "POST") {
      tagWrites++;
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "null");
      assert.deepEqual(body, [
        { name: "refs/tags/v2.0.0", oldObjectId: "0".repeat(40), newObjectId: target },
      ]);
      tag = target;
      return Response.json({
        count: 1,
        value: [
          {
            name: "refs/tags/v2.0.0",
            updateStatus: "succeeded",
            success: true,
            oldObjectId: "0".repeat(40),
            newObjectId: target,
            repositoryId,
          },
        ],
      });
    }
    throw new Error("Unexpected Azure request " + method + " " + url);
  };
  const emptyPackages: AzureUniversalPackageTransport = {
    observe: async () => ({ state: "absent" }),
    publish: async () => "failed",
  };
  return {
    fetcher,
    calls,
    get tagWrites() {
      return tagWrites;
    },
    port: createAzureReleasePublicationPort(options(fetcher, packages ?? emptyPackages)),
  };
}

void test("Azure ref adapter uses exact project/repository and create-only oldObjectId", async () => {
  const f = fixture();
  const created = await f.port.createTag(tagRequest);
  assert.equal(created.status, "created");
  assert.equal(f.tagWrites, 1);
  const patch = f.calls.find((call) => call.method === "POST");
  assert.equal(
    patch?.url,
    "https://dev.azure.com/acme/11111111-2222-3333-4444-555555555555/_apis/git/repositories/66666666-7777-8888-9999-aaaaaaaaaaaa/refs?api-version=7.1",
  );
  assert.deepEqual(await f.port.observeTag(tagRequest), {
    state: "present",
    value: {
      repository,
      tag: "v2.0.0",
      objectSha: target,
      commitSha: target,
      peeled: true,
    },
  });
});

void test("Azure tag replay is a no-op and never overwrites a ref", async (t) => {
  await t.test("same target is existing", async () => {
    const f = fixture(serviceId, target);
    assert.equal((await f.port.createTag(tagRequest)).status, "existing");
    assert.equal(f.tagWrites, 0);
  });
  await t.test("different target is a conflict", async () => {
    const f = fixture(serviceId, "b".repeat(40));
    assert.equal((await f.port.createTag(tagRequest)).status, "conflict");
    assert.equal(f.tagWrites, 0);
  });
});

void test("Azure writer identity is read from the authenticated native session", async () => {
  const f = fixture("99999999-2222-3333-4444-555555555555");
  assert.equal((await f.port.createTag(tagRequest)).status, "denied");
  assert.equal(f.tagWrites, 0);
  assert.equal(f.calls.filter((call) => call.method === "PATCH").length, 0);
});

void test("Universal Package is a canonical small release receipt and replays by byte identity", async (t) => {
  let bytes: Uint8Array | undefined;
  let publishes = 0;
  const packages: AzureUniversalPackageTransport = {
    observe: async () => (bytes === undefined ? { state: "absent" } : { state: "present", bytes }),
    publish: async (_version, value) => {
      publishes++;
      bytes = value;
      return "published";
    },
  };
  const f = fixture(serviceId, null, packages);
  assert.equal((await f.port.createTag(tagRequest)).status, "created");
  const result = await f.port.publishRelease(releaseRequest);
  assert.equal(result.status, "created");
  assert.equal(publishes, 1);
  assert.ok(bytes && bytes.byteLength < 64 * 1024);
  const parsedReceipt: unknown = JSON.parse(new TextDecoder().decode(bytes));
  assert.ok(
    parsedReceipt !== null && typeof parsedReceipt === "object" && !Array.isArray(parsedReceipt),
  );
  const receipt = Object.fromEntries(Object.entries(parsedReceipt));
  assert.equal(receipt.provider, "azure-artifacts");
  assert.equal(receipt.feedId, feedId);
  assert.equal(receipt.packageName, "rolling-release-release");
  assert.equal(receipt.packageVersion, "2.0.0");
  assert.equal(receipt.targetOid, target);
  assert.equal(receipt.publicationId, "proposal-123");
  assert.equal(receipt.notes, releaseRequest.body);
  assert.deepEqual(receipt.review, {
    proposalId: "proposal-123",
    landingOid: target,
    idempotencyKey: releaseRequest.idempotencyKey,
    notesDigest:
      "sha256:" +
      (await import("node:crypto")).createHash("sha256").update(releaseRequest.body).digest("hex"),
  });
  assert.equal((await f.port.observeRelease({ repository, tag: "v2.0.0" })).state, "present");

  await t.test("same version and exact bytes are an idempotent replay", async () => {
    assert.equal((await f.port.publishRelease(releaseRequest)).status, "existing");
    assert.equal(publishes, 1);
  });
  await t.test("response loss is recovered by one readback and not another publish", async () => {
    let lostBytes: Uint8Array | undefined;
    let attempts = 0;
    const lost: AzureUniversalPackageTransport = {
      observe: async () =>
        lostBytes === undefined ? { state: "absent" } : { state: "present", bytes: lostBytes },
      publish: async (_version, value) => {
        attempts++;
        lostBytes = value;
        return "failed";
      },
    };
    const replay = fixture(serviceId, target, lost);
    assert.equal((await replay.port.publishRelease(releaseRequest)).status, "existing");
    assert.equal(attempts, 1);
  });
});

void test("Universal Package conflicts never overwrite a different receipt", async () => {
  let bytes: Uint8Array | undefined;
  let publishes = 0;
  const packages: AzureUniversalPackageTransport = {
    observe: async () => (bytes === undefined ? { state: "absent" } : { state: "present", bytes }),
    publish: async (_version, value) => {
      publishes++;
      bytes = value;
      return "published";
    },
  };
  const creator = fixture(serviceId, target, packages);
  assert.equal((await creator.port.publishRelease(releaseRequest)).status, "created");
  const replay = fixture(serviceId, target, packages);
  assert.equal(
    (await replay.port.publishRelease({ ...releaseRequest, body: "different notes" })).status,
    "conflict",
  );
  assert.equal(publishes, 1);
});
void test("Universal Package CLI uses project scope and contains its token only in child environment", async () => {
  const f = fixture();
  let recorded: string[][] = [];
  let token: string | undefined;
  const transport = createAzureUniversalPackageTransport(
    options(f.fetcher, {
      observe: async () => ({ state: "absent" }),
      publish: async () => "failed",
    }),
    {
      fetch: async () => Response.json({ value: [] }),
      runner: {
        run: async (args, environment) => {
          recorded.push([...args]);
          token = environment.AZURE_DEVOPS_EXT_PAT;
          return true;
        },
      },
    },
  );
  assert.equal(await transport.publish("2.0.0", new TextEncoder().encode("receipt")), "published");
  assert.equal(recorded.length, 1);
  assert.ok(recorded[0]?.includes("universal"));
  assert.ok(recorded[0]?.includes("--scope"));
  assert.ok(recorded[0]?.includes("project"));
  assert.ok(recorded[0]?.includes(feedId));
  assert.ok(recorded[0]?.includes("--version"));
  assert.ok(recorded[0]?.includes("2.0.0"));
  assert.equal(token, "synthetic-test-token");
  assert.ok(!recorded[0]?.includes("synthetic-test-token"));
});
