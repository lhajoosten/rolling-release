import type { EcosystemInput, EcosystemPlan } from "./scope.ts";

/** Python scope planning is implemented with RR-010; the manifest is never guessed meanwhile. */
export function planPythonEcosystem(_input: EcosystemInput): EcosystemPlan {
  throw new Error("python version scope planning is not implemented");
}
