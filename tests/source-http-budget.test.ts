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
