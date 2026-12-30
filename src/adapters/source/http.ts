import { setTimeout as delay } from "node:timers/promises";

const transient = new Set([408, 429, 500, 502, 503, 504]);
const transientTransport = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const attempts = 4;
const maximumDelay = 10_000;

function retryAfter(response: Response) {
  const value = response.headers.get("retry-after");
  if (value === null) return 0;
  if (/^\d+$/u.test(value)) return Number(value) * 1000;
  const deadline = Date.parse(value);
  const now = Date.parse(response.headers.get("date") ?? "");
  return Math.max(0, deadline - (Number.isNaN(now) ? Date.now() : now));
}

function retryTransport(error: unknown) {
  if (error instanceof DOMException && error.name === "TimeoutError") return null;
  if (
    error instanceof TypeError &&
    error.cause &&
    typeof error.cause === "object" &&
    "code" in error.cause &&
    typeof error.cause.code === "string" &&
    transientTransport.has(error.cause.code)
  )
    return null;
  throw error;
}

async function retryableResponse(
  request: () => Promise<Response>,
  attempt: number,
  retryMissing: boolean,
  pause: (milliseconds: number) => Promise<unknown>,
) {
  const response = await request().catch(retryTransport);
  const backoff = 250 * 2 ** attempt;
  if (response === null) {
    if (attempt === attempts - 1) throw new Error("Source read transport retries exhausted");
    await pause(backoff);
    return null;
  }
  if (attempt === attempts - 1) return response;
  if (!transient.has(response.status) && !(retryMissing && response.status === 404))
    return response;
  const after = retryAfter(response);
  if (!Number.isFinite(after) || after > maximumDelay) return response;
  await response.body?.cancel();
  await pause(Math.max(after, backoff));
  return null;
}

/** Retry only an already scoped, read-only request. Never retry a write. */
export async function readSourceResponse(
  request: () => Promise<Response>,
  {
    retryMissing = false,
    pause = delay,
  }: {
    retryMissing?: boolean;
    pause?: (milliseconds: number) => Promise<unknown>;
  } = {},
) {
  for (let attempt = 0; ; attempt++) {
    const response = await retryableResponse(request, attempt, retryMissing, pause);
    if (response) return response;
  }
}
