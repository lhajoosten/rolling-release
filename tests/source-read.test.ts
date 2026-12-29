import assert from "node:assert/strict";
import test from "node:test";
import { readSourceResponse } from "../src/source/read.ts";
import { sourceLandingPullNumbers } from "../src/source/self-consumer.ts";

const noPause = async () => {};
const summary = (number: number) => ({ number, state: "merged", base: "main" });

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
  calls = 0;
  const visible = await readSourceResponse(
    async () => {
      calls++;
      if (calls === 1) return new Response(null, { status: 404 });
      return Response.json({});
    },
    { retryMissing: true, pause: noPause },
  );
  assert.equal(visible.status, 200);
  assert.equal(calls, 2);
});

void test("Source replays a failed cursor exactly and rejects skipped or reordered pages", async () => {
  const landing = "a".repeat(40);
  const other = "b".repeat(40);
  const requests: string[] = [];
  const detail = (number: number, mergeCommitSha: string) => ({
    ...summary(number),
    title: "irrelevant",
    body: "",
    head: "topic",
    headSha: other,
    baseSha: other,
    mergeCommitSha,
    author: "fixture",
    mergedBy: "fixture",
    mergedAt: 1,
  });
  const read = async (path: string) => {
    const result = await readSourceResponse(
      async () => {
        requests.push(path);
        if (path === "/pulls?state=closed") return Response.json({ items: [summary(8)], next: 8 });
        if (path === "/pulls/8") return Response.json(detail(8, other));
        if (path === "/pulls?state=closed&cursor=8") {
          if (requests.filter((entry) => entry === path).length === 1)
            return new Response(null, { status: 503 });
          return Response.json({ items: [summary(7)], next: null });
        }
        assert.equal(path, "/pulls/7");
        return Response.json(detail(7, landing));
      },
      { pause: noPause },
    );
    return result.json();
  };
  assert.deepEqual(await sourceLandingPullNumbers(new Set([landing]), read), [7]);
  assert.deepEqual(requests, [
    "/pulls?state=closed",
    "/pulls/8",
    "/pulls?state=closed&cursor=8",
    "/pulls?state=closed&cursor=8",
    "/pulls/7",
  ]);
  await assert.rejects(
    sourceLandingPullNumbers(new Set([landing]), async () => ({
      items: [summary(7), summary(8)],
      next: null,
    })),
    /pagination/u,
  );
  await assert.rejects(
    sourceLandingPullNumbers(new Set([landing]), async () => ({
      items: [summary(8), summary(7)],
      next: 8,
    })),
    /cursor/u,
  );
});
