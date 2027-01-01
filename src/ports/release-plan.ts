import type { GitObjectFormat } from "../domain/git/object-id.ts";
import type { ReleasePlanProvider } from "../domain/release-plan/model.ts";

export interface ReleaseGitTag {
  readonly name: string;
  readonly objectSha: string;
  readonly commitSha: string;
  readonly peeled: boolean;
}

export interface ReleaseGitCommit {
  readonly sha: string;
  readonly tree: string;
  readonly parents: readonly string[];
  readonly subject: string;
  readonly authorName: string;
  readonly authorEmail: string;
}

export type ReleaseGitSnapshot =
  | {
      readonly ok: true;
      readonly reason: null;
      readonly objectFormat: GitObjectFormat;
      readonly branch: string | null;
      readonly headSha: string | null;
      readonly tags: readonly ReleaseGitTag[];
    }
  | {
      readonly ok: false;
      readonly reason: "not-repository" | "shallow-history" | "tag-read-failed" | "format-unknown";
      readonly objectFormat: null;
      readonly branch: null;
      readonly headSha: null;
      readonly tags: readonly [];
    };

/** A failed Git read is distinct from a negative ancestry test or an absent path. */
export class ReleaseGitReadError extends Error {}

export interface ReleasePlanGitPort {
  readSnapshot(): Promise<ReleaseGitSnapshot>;
  readOriginRepository(provider?: ReleasePlanProvider): Promise<string | null>;
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  readFirstParentRange(from: string, to: string): Promise<readonly string[] | null>;
  readCommitRange(from: string, to: string): Promise<readonly string[] | null>;
  readCommit(sha: string): Promise<ReleaseGitCommit | null>;
  readTrackedFile(revision: string, path: string): Promise<string | null>;
}

export interface ReleasePlanPorts {
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly git: ReleasePlanGitPort;
  /** Identifies live collection at the caller boundary; both modes share range filtering. */
  readonly liveEvidence?: boolean;
  readonly providerSelected?: boolean;
  readEvidence(): Promise<unknown>;
}
