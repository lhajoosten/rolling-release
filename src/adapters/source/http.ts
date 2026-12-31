import { performance } from "node:perf_hooks";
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

export class SourceReadBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceReadBudgetError";
  }
}

export interface SourceReadOptions {
  readonly retryMissing?: boolean;
  readonly pause?: (milliseconds: number) => Promise<unknown>;
  readonly budgetMs?: number;
  readonly jitter?: boolean;
  readonly random?: () => number;
  readonly now?: () => number;
  readonly parseJson?: boolean;
}

export function createMonotonicClock(now: () => number = () => performance.now()): () => number {
  let previous = now();
  return () => {
    const current = now();
    if (current < previous) throw new SourceReadBudgetError("Source read clock moved backwards");
    previous = current;
    return current;
  };
}

function retryAfter(response: Response, now: () => number): number {
  const value = response.headers.get("retry-after");
  if (value === null) return 0;
  if (/^\d+$/u.test(value)) return Number(value) * 1000;
  const deadline = Date.parse(value);
  const current = Date.parse(response.headers.get("date") ?? "");
  return Math.max(0, deadline - (Number.isNaN(current) ? now() : current));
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

function boundedDelay(
  attempt: number,
  after: number,
  jitter: boolean,
  random: () => number,
): number {
  const backoff = 250 * 2 ** attempt;
  const randomValue = random();
  const jitterMs =
    jitter && after === 0 && Number.isFinite(randomValue)
      ? Math.floor(Math.min(0.999, Math.max(0, randomValue)) * 250)
      : 0;
  return Math.max(after, backoff + jitterMs);
}

function readBudget(options: SourceReadOptions, now: () => number) {
  const budgetMs = options.budgetMs;
  if (budgetMs !== undefined && (!Number.isFinite(budgetMs) || budgetMs <= 0))
    throw new SourceReadBudgetError("Source read budget must be positive");
  const deadline = budgetMs === undefined ? null : now() + budgetMs;
  const remaining = () =>
    deadline === null ? Number.POSITIVE_INFINITY : Math.max(0, deadline - now());
  const ensureBudget = (wait: number): void => {
    if (deadline !== null && (remaining() <= 0 || wait >= remaining()))
      throw new SourceReadBudgetError("Source read budget exceeded");
  };

  return ensureBudget;
}

function checkedRequest(
  request: () => Promise<Response>,
  options: SourceReadOptions,
  now: () => number,
) {
  const performRequest = async (): Promise<Response> => {
    now();
    const response = await request();
    now();
    if (options.parseJson !== true || response.status !== 200) return response;
    const text = await response.text();
    const value: unknown = JSON.parse(text);
    if (value === undefined) throw new SyntaxError("Invalid JSON response");
    return new Response(text, { status: response.status, headers: response.headers });
  };

  return performRequest;
}

function retryDelay(
  response: Response,
  attempt: number,
  options: SourceReadOptions,
  now: () => number,
  ensureBudget: (wait: number) => void,
) {
  if (
    !transient.has(response.status) &&
    !(options.retryMissing === true && response.status === 404)
  )
    return null;
  const after = retryAfter(response, now);
  if (!Number.isFinite(after)) return null;
  const wait = boundedDelay(attempt, after, options.jitter === true, options.random ?? Math.random);
  ensureBudget(wait);
  if (after > maximumDelay) return null;

  return wait;
}

/** Retry only an already scoped, read-only request. Never retry a write. */
export async function readSourceResponse(
  request: () => Promise<Response>,
  options: SourceReadOptions = {},
): Promise<Response> {
  const pause = options.pause ?? delay;
  const now = createMonotonicClock(options.now);
  const random = options.random ?? Math.random;
  const ensureBudget = readBudget(options, now);
  const performRequest = checkedRequest(request, options, now);
  for (let attempt = 0; ; attempt++) {
    ensureBudget(0);
    const response = await performRequest().catch(retryTransport);
    if (response === null) {
      if (attempt === attempts - 1) throw new Error("Source read transport retries exhausted");
      const wait = boundedDelay(attempt, 0, options.jitter === true, random);
      ensureBudget(wait);
      await pause(wait);
      ensureBudget(0);
      continue;
    }
    if (attempt === attempts - 1) return response;
    const wait = retryDelay(response, attempt, options, now, ensureBudget);
    if (wait === null) return response;
    await response.body?.cancel();
    await pause(wait);
    ensureBudget(0);
  }
}
