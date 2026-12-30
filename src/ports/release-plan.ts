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

export interface ReleasePlanGitPort {
  readSnapshot(): Promise<ReleaseGitSnapshot>;
  isAncestor(ancestor: string, descendant: string): Promise<boolean>;
  readFirstParentRange(from: string, to: string): Promise<readonly string[] | null>;
  readCommit(sha: string): Promise<ReleaseGitCommit | null>;
}

export interface ReleasePlanPorts {
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly git: ReleasePlanGitPort;
  readEvidence(): Promise<unknown>;
  readConfig(): Promise<string | null>;
  readChangelog(): Promise<string | null>;
}
