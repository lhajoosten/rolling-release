import assert from "node:assert/strict";
import test from "node:test";

import {
  claimAzureTag,
  type AzureRefClaimInput,
  type AzureRefClaimPort,
  type AzureRefScope,
  type AzureRefUpdateRequest,
} from "./helpers/ado-ref-claim-harness.ts";

const input: AzureRefClaimInput = {
  organization: "acme",
  projectId: "11111111-2222-3333-4444-555555555555",
  repositoryId: "66666666-7777-8888-9999-aaaaaaaaaaaa",
  expectedPrincipalId: "01234567-0123-0123-0123-012345678901",
  authenticatedPrincipalId: "01234567-0123-0123-0123-012345678901",
  ref: "refs/tags/v2.0.0",
  targetObjectId: "a".repeat(40),
};

function port(
  observations: (string | null)[],
  update: () => Promise<"succeeded" | "stale" | "denied">,
) {
  const reads: AzureRefScope[] = [];
  const writes: AzureRefUpdateRequest[] = [];
  const client: AzureRefClaimPort = {
    observe: async (request) => {
      reads.push(request);
      return observations.shift() ?? null;
    },
    update: async (request) => {
      writes.push(request);
      return update();
    },
  };
  return { client, reads, writes };
}

void test("Azure tag claim binds project and repository and uses zero oldObjectId", async () => {
  const { client, reads, writes } = port([null, input.targetObjectId], async () => "succeeded");

  assert.deepEqual(await claimAzureTag(input, client), { status: "created" });
  assert.equal(reads.length, 2);
  assert.equal(
    reads[0]?.url,
    "https://dev.azure.com/acme/11111111-2222-3333-4444-555555555555/_apis/git/repositories/66666666-7777-8888-9999-aaaaaaaaaaaa/refs?api-version=7.1",
  );
  assert.equal(reads[0]?.ref, "refs/tags/v2.0.0");
  assert.deepEqual(writes[0]?.body, [
    { name: "refs/tags/v2.0.0", oldObjectId: "0".repeat(40), newObjectId: input.targetObjectId },
  ]);
});

void test("Azure tag replay returns an exact existing ref without another write", async () => {
  const { client, reads, writes } = port([input.targetObjectId], async () => {
    throw new Error("must not write");
  });

  assert.deepEqual(await claimAzureTag(input, client), { status: "existing" });
  assert.equal(reads.length, 1);
  assert.equal(writes.length, 0);
});

void test("lost Azure response is resolved by readback and never blindly retried", async () => {
  const { client, writes } = port([null, input.targetObjectId], async () => {
    throw new Error("response lost");
  });

  assert.deepEqual(await claimAzureTag(input, client), { status: "existing" });
  assert.equal(writes.length, 1);
});

void test("Azure tag claim reports unresolved loss and conflicting readback", async (t) => {
  await t.test("absent after a lost response", async () => {
    const { client, writes } = port([null, null], async () => {
      throw new Error("response lost");
    });
    assert.deepEqual(await claimAzureTag(input, client), { status: "unverified" });
    assert.equal(writes.length, 1);
  });

  await t.test("another object won the ref", async () => {
    const { client } = port([null, "b".repeat(40)], async () => "stale");
    assert.deepEqual(await claimAzureTag(input, client), { status: "conflict" });
  });
});

void test("Azure tag claim requires the expected native principal before observation", async () => {
  const { client, reads, writes } = port([], async () => "denied");

  assert.deepEqual(
    await claimAzureTag(
      { ...input, authenticatedPrincipalId: "99999999-2222-3333-4444-555555555555" },
      client,
    ),
    { status: "denied" },
  );
  assert.equal(reads.length, 0);
  assert.equal(writes.length, 0);
});
