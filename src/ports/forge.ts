import type { ReleaseGitTag } from "./release-plan.ts";
import type {
  ForgeCapabilities,
  ForgeCasDecision,
  ForgeCasRequest,
  ForgeCommit,
  ForgeOperationDecision,
  ForgePage,
  ForgeProvider,
  ForgePullRequest,
  ForgePullRequestSummary,
  ForgePullState,
  ForgeRelease,
  ForgeRepository,
  ForgeWriteRequest,
} from "../domain/forge/model.ts";

export type ForgeReadFailureReason =
  | "unauthenticated"
  | "unavailable"
  | "invalid"
  | "budget-exceeded"
  | "unsupported";

export type ForgeReadResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: ForgeReadFailureReason };

export interface ForgePullRequestPageQuery {
  readonly repository: string;
  readonly state: ForgePullState;
  readonly cursor?: string | undefined;
}

export interface ForgeReleasePageQuery {
  readonly repository: string;
  readonly cursor?: string | undefined;
}

/** Provider-neutral read contract. Write capabilities are decisions, never retryable requests. */
export interface ForgeContractPort {
  readonly kind: ForgeProvider;
  readonly supported: boolean;
  readonly capabilities: ForgeCapabilities;
  verifySnapshot?(head: string, tags: readonly ReleaseGitTag[]): Promise<ForgeReadResult<boolean>>;
  readRepository(): Promise<ForgeReadResult<ForgeRepository>>;
  readPullRequestPage(
    query: ForgePullRequestPageQuery,
  ): Promise<ForgeReadResult<ForgePage<ForgePullRequestSummary>>>;
  readPullRequest(repository: string, number: number): Promise<ForgeReadResult<ForgePullRequest>>;
  readPullRequestCommits(
    repository: string,
    number: number,
    head: string,
  ): Promise<ForgeReadResult<readonly ForgeCommit[]>>;
  readCommit(repository: string, sha: string): Promise<ForgeReadResult<ForgeCommit>>;
  readReleasePage(query: ForgeReleasePageQuery): Promise<ForgeReadResult<ForgePage<ForgeRelease>>>;
  checkWrite(request: ForgeWriteRequest): ForgeOperationDecision;
}

export interface ForgeCasProxyPort {
  check(request: ForgeCasRequest): Promise<ForgeCasDecision>;
}

/** Source also satisfies the existing doctor port without weakening its read-only boundary. */
export interface SourceForgePort extends ForgeContractPort {
  readonly kind: "source";
  readBranchRules(): Promise<ForgeReadResult<unknown>>;
  readTagRules(): Promise<ForgeReadResult<unknown>>;
  readReleases(): Promise<ForgeReadResult<unknown>>;
  commitExists(repository: string, sha: string): Promise<ForgeReadResult<"exists" | "missing">>;
  commitTree(repository: string, sha: string): Promise<ForgeReadResult<string>>;
}

export interface GithubForgePort extends ForgeContractPort {
  readonly kind: "github";
  readBranchRules(): Promise<ForgeReadResult<unknown>>;
  readTagRules(): Promise<ForgeReadResult<unknown>>;
  readReleases(): Promise<ForgeReadResult<unknown>>;
  commitExists(repository: string, sha: string): Promise<ForgeReadResult<"exists" | "missing">>;
  commitTree(repository: string, sha: string): Promise<ForgeReadResult<string>>;
}
