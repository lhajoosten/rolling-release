import assert from "node:assert/strict";
import test from "node:test";
import { readSourceResponse } from "../src/adapters/source/http.ts";

const noPause = async () => {};

void test("bounded Source reads respect Retry-After and stop on permanent failures", async () => {
  const delays: number[] = [];
  const pause = async (ms: number) => {
    delays.push(ms);
  };
  const replies = [
    new Response(null, { status: 503, headers: { "Retry-After": "3" } }),
    new Response(null, {
      status: 429,
      headers: {
        date: "Fri, 01 Jan 2027 00:00:00 GMT",
        "Retry-After": "Fri, 01 Jan 2027 00:00:02 GMT",
      },
    }),
    new Response(null, { status: 502 }),
    Response.json({ ok: true }),
  ];
  const result = await readSourceResponse(
    async () => {
      const reply = replies.shift();
      assert.ok(reply);
      return reply;
    },
    { pause },
  );
  assert.equal(result.status, 200);
  assert.deepEqual(delays, [3000, 2000, 1000]);

  for (const status of [400, 401, 403, 404]) {
    const failure = await readSourceResponse(async () => new Response(null, { status }), {
      pause: async () => {
        assert.fail("permanent failure was retried");
      },
    });
    assert.equal(failure.status, status);
  }
  const slow = await readSourceResponse(
    async () => new Response(null, { status: 503, headers: { "Retry-After": "60" } }),
    {
      pause: async () => {
        assert.fail("unbounded delay");
      },
    },
  );
  assert.equal(slow.status, 503);
});

void test("transient transport retries are bounded and redirects are left rejected", async () => {
  let calls = 0;
  const pending = await readSourceResponse(
    async () => {
      calls++;
      if (calls === 1) throw new DOMException("fixture", "TimeoutError");
      return new Response(null, { status: 503 });
    },
    { pause: noPause },
  );
  assert.equal(pending.status, 503);
  assert.equal(calls, 4);
  await assert.rejects(
    readSourceResponse(
      async () => {
        throw new TypeError("unexpected redirect");
      },
      { pause: noPause },
    ),
    /redirect/u,
  );
  const retryable = await readSourceResponse(
    async () => {
      calls++;
      if (calls === 5) {
        throw new TypeError("connection reset", {
          cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }),
        });
      }
      return Response.json({});
    },
    { pause: noPause },
  );
  assert.equal(retryable.status, 200);
  calls = 0;
  await assert.rejects(
    readSourceResponse(
      async () => {
        calls++;
        throw new DOMException("fixture", "TimeoutError");
      },
      { pause: noPause },
    ),
    /retries exhausted/u,
  );
  assert.equal(calls, 4);
  const visible = await readSourceResponse(
    async () => {
      calls++;
      if (calls === 5) return new Response(null, { status: 404 });
      return Response.json({});
    },
    { retryMissing: true, pause: noPause },
  );
  assert.equal(visible.status, 200);
});

void test("Retry-After without a parseable date uses bounded local time", async () => {
  const delays: number[] = [];
  const result = await readSourceResponse(
    async () =>
      new Response(null, {
        status: 429,
        headers: { "Retry-After": "Thu, 01 Jan 1970 00:00:00 GMT" },
      }),
    {
      pause: async (milliseconds) => {
        delays.push(milliseconds);
        return undefined;
      },
    },
  );
  assert.equal(result.status, 429);
  assert.deepEqual(delays, [250, 500, 1000]);
});
