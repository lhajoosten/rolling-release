import type { EcosystemInput, EcosystemPlan } from "./scope.ts";

/** Cargo scope planning is implemented with RR-011; the manifest is never guessed meanwhile. */
export function planCargoEcosystem(_input: EcosystemInput): EcosystemPlan {
  throw new Error("cargo version scope planning is not implemented");
}
