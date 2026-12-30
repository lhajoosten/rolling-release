import assert from "node:assert/strict";
import test from "node:test";

import { readSourceResponse } from "../src/adapters/source/http.ts";

void test("[RR-016] Given a total budget smaller than Retry-After, When a Source read retries, Then it fails without an unbounded pause", async () => {
  let calls = 0;
  const delays: number[] = [];
  await assert.rejects(
    readSourceResponse(
      async () => {
        calls++;
        return new Response(null, { status: 503, headers: { "Retry-After": "1" } });
      },
      {
        budgetMs: 100,
        pause: async (milliseconds) => {
          delays.push(milliseconds);
        },
      },
    ),
    /budget/u,
  );
  assert.equal(calls, 1);
  assert.deepEqual(delays, []);
});

void test("[RR-016] Given transient responses and injected randomness, When backoff is bounded, Then jitter stays within the attempt bound", async () => {
  const delays: number[] = [];
  const replies = [
    new Response(null, { status: 503 }),
    new Response(null, { status: 503 }),
    Response.json({ ok: true }),
  ];
  const result = await readSourceResponse(
    async () => {
      const reply = replies.shift();
      assert.ok(reply);
      return reply;
    },
    {
      jitter: true,
      random: () => 0.5,
      pause: async (milliseconds) => {
        delays.push(milliseconds);
      },
    },
  );
  assert.equal(result.status, 200);
  assert.deepEqual(delays, [375, 625]);
});

void test("[M3 review] Given a rewound clock, When the read budget is enforced, Then it fails instead of extending work", async () => {
  let current = 0;
  let calls = 0;
  await assert.rejects(
    readSourceResponse(
      async () => {
        calls++;
        if (calls === 1) {
          current = 1000;
          return new Response(null, { status: 503 });
        }
        current = 0;
        return Response.json({ ok: true });
      },
      { budgetMs: 30_000, now: () => current, pause: async () => {} },
    ),
    /clock|budget/u,
  );
});

void test("[M3 review] Given a socket failure while consuming a response body, When JSON is read, Then the request is retried", async () => {
  let calls = 0;
  const result = await readSourceResponse(
    async () => {
      calls++;
      if (calls === 1) {
        const broken = new Response("not-json", { status: 200 });
        Object.defineProperty(broken, "text", {
          value: () => {
            throw new TypeError("socket reset", {
              cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
            });
          },
        });
        return broken;
      }
      return Response.json({ ok: true });
    },
    { parseJson: true, pause: async () => {} },
  );
  assert.equal(calls, 2);
  assert.deepEqual(await result.json(), { ok: true });
});
