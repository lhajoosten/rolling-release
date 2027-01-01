import assert from "node:assert/strict";
import test from "node:test";

import { verifiedAzureIdentityDisplayName } from "../src/adapters/ado/identity.ts";

const buildServiceId = "00000000-0000-4000-8000-000000000001";
const projectGuid = "00000000-0000-4000-8000-000000000002";
const serviceName = "rr-v2-qualification Build Service (acme)";

void test("Azure Build Service display name uses the verified custom name, not the provider GUID", () => {
  assert.equal(
    verifiedAzureIdentityDisplayName(
      {
        id: buildServiceId,
        providerDisplayName: projectGuid,
        customDisplayName: serviceName,
      },
      buildServiceId,
    ),
    serviceName,
  );
});

void test("Azure identity display name rejects a different principal and missing custom name", () => {
  assert.equal(
    verifiedAzureIdentityDisplayName(
      { id: "f".repeat(36), customDisplayName: serviceName },
      buildServiceId,
    ),
    null,
  );
  assert.equal(
    verifiedAzureIdentityDisplayName(
      { id: buildServiceId, providerDisplayName: projectGuid },
      buildServiceId,
    ),
    null,
  );
});
