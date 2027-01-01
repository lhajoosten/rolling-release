import type { VersionScopeFailureKind } from "./errors.ts";
import type { VersionDirectories } from "../versions/version-paths.ts";

/** One allowlisted version-file change: a repository-relative path and its full new bytes. */
export interface VersionFileChange {
  readonly path: string;
  readonly content: string;
}

/** The resolved ecosystem roots of one release scope; null means the ecosystem is absent. */
export interface VersionScope {
  readonly node: string | null;
  readonly python: string | null;
  readonly cargo: string | null;
}

export interface VersionFileInput {
  /** Repository-relative paths of the inspected tree; iteration order never matters. */
  readonly paths: readonly string[];
  /** Revision-bound content reader; null means the path is absent. */
  readonly read: (path: string) => string | null;
  readonly directories: VersionDirectories;
  readonly currentVersion: string | null;
  readonly nextVersion: string;
}

export interface VersionScopeFailure {
  readonly kind: VersionScopeFailureKind;
  readonly detail: string;
  readonly path?: string;
}

export type VersionFilePlan =
  | {
      readonly ok: true;
      readonly scope: VersionScope;
      readonly files: readonly VersionFileChange[];
    }
  | {
      readonly ok: false;
      readonly failure: VersionScopeFailure;
    };

/** Shared inputs every ecosystem planner receives. */
export interface EcosystemInput {
  readonly paths: readonly string[];
  readonly read: (path: string) => string | null;
  /** Repository-relative ecosystem root; empty string means the repository root. */
  readonly root: string;
  readonly currentVersion: string | null;
  readonly nextVersion: string;
}

/** One ecosystem's planned result; null capturedVersion means the ecosystem is absent. */
export interface EcosystemPlan {
  readonly present: boolean;
  readonly capturedVersion: string | null;
  readonly files: readonly VersionFileChange[];
}

export function ecosystemReader(input: EcosystemInput) {
  const prefix = input.root;
  const repoPath = (relative: string) => (prefix === "" ? relative : `${prefix}/${relative}`);
  const get = (relative: string) => input.read(repoPath(relative));
  return { repoPath, get };
}
