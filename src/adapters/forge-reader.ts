import type { ForgeCommit } from "../domain/forge/model.ts";
import type { ForgeReadResult } from "../ports/forge.ts";
import { createMonotonicClock, HttpReadBudgetError, readHttpResponse } from "./http.ts";

interface TransportOptions {
  readonly fetch?: typeof fetch | undefined;
  readonly pause?: (milliseconds: number) => Promise<unknown>;
  readonly budgetMs?: number;
  readonly timeoutMs?: number;
  readonly jitter?: boolean;
  readonly random?: () => number;
  readonly now?: () => number;
}

export function sameOids(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function sameCommit(left: ForgeCommit, right: ForgeCommit): boolean {
  return (
    left.repository === right.repository &&
    left.sha === right.sha &&
    left.tree === right.tree &&
    sameOids(left.parents, right.parents) &&
    left.subject === right.subject &&
    left.authorName === right.authorName &&
    left.authorEmail === right.authorEmail
  );
}

export function forgeReader(
  options: TransportOptions,
  base: string,
  provider: "Source" | "GitHub" | "Azure Repos",
  headers: Readonly<Record<string, string>>,
) {
  const fetcher = options.fetch ?? fetch;
  const pause = options.pause;
  const now = createMonotonicClock(options.now);
  const random = options.random ?? Math.random;
  const budgetMs = options.budgetMs ?? 30_000;
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!Number.isFinite(budgetMs) || budgetMs <= 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error(`${provider} read budget and timeout must be positive`);
  const deadline = now() + budgetMs;
  const remaining = () => Math.max(0, deadline - now());

  const request = (path: string) => {
    const url = base + path;
    const budget = remaining();
    if (budget <= 0) throw new HttpReadBudgetError(`${provider} read budget exceeded`);
    return readHttpResponse(
      () => {
        const callBudget = remaining();
        if (callBudget <= 0) throw new HttpReadBudgetError(`${provider} read budget exceeded`);
        return fetcher(url, {
          method: "GET",
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(Math.max(1, Math.floor(Math.min(timeoutMs, callBudget)))),
        });
      },
      {
        ...(pause === undefined ? {} : { pause }),
        budgetMs: budget,
        jitter: options.jitter ?? true,
        random,
        now,
        parseJson: true,
      },
    );
  };

  const readResponse = async (path: string): Promise<ForgeReadResult<Response>> => {
    let response: Response;
    try {
      response = await request(path);
    } catch (error) {
      if (error instanceof HttpReadBudgetError) return { ok: false, reason: "budget-exceeded" };
      return { ok: false, reason: "unavailable" };
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      return { ok: false, reason: "unauthenticated" };
    }
    return { ok: true, value: response };
  };
  return readResponse;
}
