export type VersionScopeFailureKind =
  | "manifest-missing"
  | "version-divergent"
  | "version-ambiguous"
  | "layout-unsupported"
  | "input-unsafe"
  | "lock-stale";

/** A typed, structured rejection. The planner never guesses past a scope failure. */
export class VersionScopeError extends Error {
  readonly kind: VersionScopeFailureKind;
  readonly path: string | undefined;

  constructor(kind: VersionScopeFailureKind, detail: string, path?: string) {
    super(detail);
    this.name = "VersionScopeError";
    this.kind = kind;
    this.path = path;
  }
}
