import { decideForgeCas } from "../../domain/forge/write-policy.ts";
import type {
  ForgeCapabilities,
  ForgeCasObservation,
  ForgeCasRequest,
} from "../../domain/forge/model.ts";
import type { ForgeCasProxyPort } from "../../ports/forge.ts";

export interface SourceCasProxyOptions {
  readonly capabilities: ForgeCapabilities;
  readonly observe: (request: ForgeCasRequest) => Promise<ForgeCasObservation>;
}

/** Observation-only CAS proxy. It has no create, publish, edit, close or namespace method. */
export function createSourceCasProxy(options: SourceCasProxyOptions): ForgeCasProxyPort {
  return {
    async check(request: ForgeCasRequest) {
      const observation = await options.observe(request);
      return decideForgeCas(options.capabilities, request, observation);
    },
  };
}
