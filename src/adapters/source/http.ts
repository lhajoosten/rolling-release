// Adapter for source HTTP interactions
// Source compatibility facade: bounded HTTP retries and budgets live in
// ../http.ts so Source and GitHub share the same read-only transport policy.
export {
  createMonotonicClock,
  HttpReadBudgetError as SourceReadBudgetError,
  readHttpResponse as readSourceResponse,
} from "../http.ts";
export type { HttpReadOptions as SourceReadOptions } from "../http.ts";
