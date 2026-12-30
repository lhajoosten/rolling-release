import { VersionFilesError } from "../versions/version-adapters.ts";
import { parseVersionDirectories } from "../versions/version-paths.ts";
import { planCargoEcosystem } from "./cargo-ecosystem.ts";
import { VersionScopeError } from "./errors.ts";
import { planNodeEcosystem } from "./node-ecosystem.ts";
import { planPythonEcosystem } from "./python-ecosystem.ts";
import type {
  EcosystemInput,
  EcosystemPlan,
  VersionFileChange,
  VersionFileInput,
  VersionFilePlan,
} from "./scope.ts";

export { VersionScopeError } from "./errors.ts";
export { poetryContentHash } from "./python-ecosystem.ts";
export type { VersionScopeFailureKind } from "./errors.ts";
export type {
  EcosystemInput,
  EcosystemPlan,
  VersionFileChange,
  VersionFileInput,
  VersionFilePlan,
  VersionScope,
  VersionScopeFailure,
} from "./scope.ts";

type EcosystemName = "node" | "python" | "cargo";

interface EcosystemDescriptor {
  readonly name: EcosystemName;
  readonly manifest: string;
  readonly lockFiles: readonly string[];
  readonly plan: (input: EcosystemInput) => EcosystemPlan;
}

const ecosystems: readonly EcosystemDescriptor[] = [
  {
    name: "node",
    manifest: "package.json",
    lockFiles: ["package-lock.json", "npm-shrinkwrap.json", "bun.lock", "bun.lockb"],
    plan: planNodeEcosystem,
  },
  {
    name: "python",
    manifest: "pyproject.toml",
    lockFiles: ["uv.lock", "poetry.lock"],
    plan: planPythonEcosystem,
  },
  {
    name: "cargo",
    manifest: "Cargo.toml",
    lockFiles: ["Cargo.lock"],
    plan: planCargoEcosystem,
  },
];

function manifestPath(root: string, manifest: string): string {
  return root === "" ? manifest : `${root}/${manifest}`;
}

/** Plan every version-file update of the shared scope, or reject the entire scope. */
export function planVersionUpdates(input: VersionFileInput): VersionFilePlan {
  try {
    const directories = parseVersionDirectories(input.directories);
    const paths = [...input.paths].toSorted();
    const scope: { -readonly [K in EcosystemName]: string | null } = {
      node: null,
      python: null,
      cargo: null,
    };
    const capturedVersions: (string | null)[] = [];
    const files: VersionFileChange[] = [];

    for (const ecosystem of ecosystems) {
      const root = directories[ecosystem.name] ?? "";
      const manifest = manifestPath(root, ecosystem.manifest);
      const manifestPresent = input.read(manifest) !== null;
      const lockPresent = ecosystem.lockFiles.some(
        (lock) => input.read(manifestPath(root, lock)) !== null,
      );
      if (!manifestPresent) {
        if (root !== "")
          throw new VersionScopeError(
            "manifest-missing",
            `The configured ${ecosystem.name} root has no ${ecosystem.manifest}.`,
            manifest,
          );
        if (lockPresent)
          throw new VersionScopeError(
            "layout-unsupported",
            `A ${ecosystem.name} lockfile requires ${ecosystem.manifest}.`,
            manifest,
          );
        continue;
      }
      const result = ecosystem.plan({
        paths,
        read: input.read,
        root,
        currentVersion: input.currentVersion,
        nextVersion: input.nextVersion,
      });
      scope[ecosystem.name] = root;
      capturedVersions.push(result.capturedVersion);
      files.push(...result.files);
    }

    if (input.currentVersion === null && new Set(capturedVersions).size > 1)
      throw new VersionScopeError(
        "version-ambiguous",
        "Bootstrap versions disagree across ecosystems; align them before planning.",
      );

    files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    return { ok: true, scope, files };
  } catch (error) {
    if (error instanceof VersionScopeError)
      return {
        ok: false,
        failure: {
          kind: error.kind,
          detail: error.message,
          ...(error.path === undefined ? {} : { path: error.path }),
        },
      };
    if (error instanceof VersionFilesError)
      return { ok: false, failure: { kind: "layout-unsupported", detail: error.message } };
    throw error;
  }
}
