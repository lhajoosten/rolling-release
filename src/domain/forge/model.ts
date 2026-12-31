import type { GitObjectFormat } from "../git/object-id.ts";

export type ForgeProvider = "source" | "github" | "ado";
export type ForgePullState = "open" | "closed" | "merged";
export type ForgeRefKind = "branch" | "tag" | "pull";

export interface ForgeRepository {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly visibility: string;
  readonly objectFormat: GitObjectFormat;
  readonly defaultBranch: string;
  readonly archived: boolean;
  readonly viewerCanAdminister: boolean;
  readonly branches: readonly string[];
}

export interface ForgeRef {
  readonly repository: string;
  readonly kind: ForgeRefKind;
  readonly name: string;
  readonly sha: string;
  readonly tree: string | null;
}

export interface ForgeBranch extends ForgeRef {
  readonly kind: "branch";
}

export interface ForgeTag {
  readonly repository: string;
  readonly name: string;
  readonly objectSha: string;
  readonly commitSha: string;
  readonly peeled: boolean;
}

export interface ForgeCommit {
  readonly repository: string;
  readonly sha: string;
  readonly tree: string;
  readonly parents: readonly string[];
  readonly subject: string;
  readonly authorName: string;
  readonly authorEmail: string;
}

export interface ForgeLanding {
  readonly sha: string;
  readonly tree: string;
  readonly parents: readonly string[];
}

export interface ForgePullRequestSummary {
  readonly landingSha?: string;
  readonly number: number;
  readonly state: ForgePullState;
  readonly draft: boolean;
  readonly author: string | null;
  readonly base: ForgeRef;
  readonly head: ForgeRef;
}

export interface ForgePullRequest extends ForgePullRequestSummary {
  readonly title: string;
  readonly body: string;
  readonly mergeBase: ForgeRef | null;
  readonly landing: ForgeLanding | null;
  readonly originalCommits: readonly ForgeCommit[];
}

export interface ForgePage<T> {
  readonly items: readonly T[];
  readonly next: string | null;
}

export interface ForgeRelease {
  readonly id: string;
  readonly tag: string;
  readonly name: string;
  readonly body: string;
  readonly targetOid: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
}

export interface ForgeDraft {
  readonly repository: string;
  readonly releaseBranch: string;
  readonly proposalBranch: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly title: string;
  readonly body: string;
}

export interface ForgePublication {
  readonly repository: string;
  readonly tag: string;
  readonly targetOid: string;
  readonly releaseId: string;
}

export interface ForgeCapabilities {
  readonly readRepository: boolean;
  readonly readPullRequests: boolean;
  readonly readCommits: boolean;
  readonly readReleases: boolean;
  readonly createDraft: boolean;
  readonly publishRelease: boolean;
  readonly editPullRequest: boolean;
  readonly closePullRequest: boolean;
  readonly namespaceOperations: boolean;
}

export type ForgeWriteOperation =
  | "create-draft"
  | "publish-release"
  | "edit-pull-request"
  | "close-pull-request"
  | "namespace-operation";

export interface ForgeWriteRequest {
  readonly operation: ForgeWriteOperation;
  readonly repository: string;
  readonly releaseBranch?: string | undefined;
  readonly proposalBranch?: string | undefined;
  readonly baseSha?: string | undefined;
  readonly headSha?: string | undefined;
  readonly tag?: string | undefined;
  readonly targetOid?: string | undefined;
  readonly releaseId?: string | undefined;
  readonly draft?: boolean | undefined;
}

export interface ForgeOperationDecision {
  readonly allowed: boolean;
  readonly reason: "unsupported" | "scope-mismatch" | "invalid-request" | null;
}

export interface ForgeCasObservation {
  readonly repository: string;
  readonly ref: string;
  readonly sha: string;
}

export interface ForgeCasRequest {
  readonly operation: ForgeWriteOperation;
  readonly repository: string;
  readonly ref: string;
  readonly expectedSha: string;
  readonly nextSha: string;
}

export interface ForgeCasDecision {
  readonly allowed: boolean;
  readonly reason: "unsupported" | "stale" | "scope-mismatch" | "invalid-request" | null;
}
