import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { qualifyCapturedConsumers } from "../src/domain/migration/consumers.ts";

const pin = "a".repeat(40);
const tree = "b".repeat(40);
const hash = `sha256:${"c".repeat(64)}`;

void test("M8 captured consumer evidence remains blocked and live qualification is not claimed", async () => {
  const value: unknown = JSON.parse(
    await readFile(new URL("./fixtures/captured/consumer-pins.json", import.meta.url), "utf8"),
  );
  const collection = qualifyCapturedConsumers(value);
  assert.notEqual(collection, null);
  if (collection !== null) {
    assert.equal(collection.live, "not-performed");
    assert.equal(collection.consumers.length, 5);
    assert.ok(collection.consumers.every((consumer) => consumer.status === "blocked"));
    assert.ok(
      collection.consumers.some((consumer) => consumer.blockers.includes("LEGACY_REVIEW_PRESENT")),
    );
    assert.ok(
      collection.consumers.some((consumer) => consumer.blockers.includes("PIN_UNAVAILABLE")),
    );
  }
});

void test("M8 synthetic consumer pin, runtime, lock and baseline can be green", () => {
  const lock = JSON.stringify({
    version: 1,
    imports: {
      [`lhajoosten/rolling-release@${pin}`]: { commit: pin, tree, hash },
    },
  });
  const value = {
    schema: 1,
    consumers: [
      {
        repository: "acme/widget",
        checkoutHead: "d".repeat(40),
        stableTags: ["v1.2.3"],
        expectedLatestTag: "v1.2.3",
        config: "{}",
        legacyReviewRecordPresent: false,
        sourceLock: lock,
        sourceWorkflow: `import { rollingRelease } from "src:lhajoosten/rolling-release@${pin}/.source/rolling-release.ts";\nexport default rollingRelease({ revision: "${pin}" });`,
        manifestFiles: ["package.json"],
        pinReachable: true,
      },
    ],
  };
  const collection = qualifyCapturedConsumers(value);
  assert.notEqual(collection, null);
  if (collection !== null) {
    assert.equal(collection.consumers[0]?.status, "green");
    assert.deepEqual(collection.consumers[0]?.blockers, []);
    assert.equal(collection.consumers[0]?.pin?.reachable, true);
  }
});

void test("M8 malformed consumer evidence fails closed", () => {
  assert.equal(qualifyCapturedConsumers({}), null);
  assert.equal(qualifyCapturedConsumers({ schema: 1, consumers: [] }), null);
  assert.equal(
    qualifyCapturedConsumers({
      schema: 1,
      consumers: [{ repository: "acme/widget", pinReachable: "yes" }],
    }),
    null,
  );
  assert.equal(
    qualifyCapturedConsumers({
      schema: 1,
      consumers: [
        {
          repository: "acme/widget",
          checkoutHead: "d".repeat(40),
          stableTags: ["not-a-tag"],
          expectedLatestTag: "not-a-tag",
          config: null,
          legacyReviewRecordPresent: false,
          sourceLock: null,
          sourceWorkflow: "",
          manifestFiles: ["package.json"],
        },
        {
          repository: "acme/widget",
          checkoutHead: "d".repeat(40),
          stableTags: [],
          expectedLatestTag: null,
          config: null,
          legacyReviewRecordPresent: false,
          sourceLock: null,
          sourceWorkflow: "",
          manifestFiles: ["package.json"],
        },
      ],
    }),
    null,
  );
});

void test("M8 partial upgrades, absent boundaries and stale latest tags are not green", () => {
  const workflow = `import {rollingRelease} from "src:lhajoosten/rolling-release@${pin}/.source/rolling-release.ts";`;
  const good = {
    repository: "acme/widget",
    checkoutHead: "d".repeat(40),
    stableTags: ["v1.2.3"],
    expectedLatestTag: "v1.2.3",
    config: "{}",
    legacyReviewRecordPresent: false,
    sourceLock: JSON.stringify({
      version: 1,
      imports: { [`lhajoosten/rolling-release@${pin}`]: { commit: pin, tree, hash } },
    }),
    sourceWorkflow: workflow + `rollingRelease({revision:"${pin}"});`,
    manifestFiles: ["package.json"],
    pinReachable: true,
  };
  assert.equal(qualifyCapturedConsumers({ schema: 1, consumers: [good, good] }), null);
  for (const invalid of [
    { manifestFiles: [] },
    { manifestFiles: [null] },
    { expectedLatestTag: "1.0.0" },
    { expectedLatestTag: "vno" },
    { config: false },
    { sourceWorkflow: null },
    { sourceLock: 1 },
    { pinReachable: 0 },
    { legacyReviewRecordPresent: null },
    { stableTags: ["vbad"] },
    { checkoutHead: "bad" },
    { repository: "invalid" },
  ])
    assert.equal(
      qualifyCapturedConsumers({ schema: 1, consumers: [{ ...good, ...invalid }] }),
      null,
    );
  for (const changed of [
    { config: "{" },
    { config: null, sourceLock: null },
    { expectedLatestTag: "v2.0.0" },
    {
      stableTags: [],
      expectedLatestTag: null,
      config: JSON.stringify({ startSha: good.checkoutHead }),
    },
    {
      sourceWorkflow:
        workflow.replace("rollingRelease", "releasePlan").replace(pin, tree) + good.sourceWorkflow,
    },
    { sourceWorkflow: workflow },
    { sourceWorkflow: workflow + "rollingRelease({revision:dynamic});" },
    { stableTags: ["v1.10.0", "v1.2.3"] },
    { stableTags: [], expectedLatestTag: null },
  ]) {
    const result = qualifyCapturedConsumers({ schema: 1, consumers: [{ ...good, ...changed }] });
    assert.equal(result?.consumers[0]?.status, "blocked");
  }
});
