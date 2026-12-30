import type { BlockerCode, RegistryProbe } from "../../domain/doctor/model.ts";

function statusBlocker(probe: RegistryProbe, publishImage: boolean): BlockerCode | null {
  switch (probe.status) {
    case "ready":
      return null;
    case "disabled":
      return publishImage ? "REGISTRY_UNCONFIGURED" : null;
    case "unconfigured":
      return "REGISTRY_UNCONFIGURED";
    case "credentials-missing":
      return "REGISTRY_CREDENTIALS_MISSING";
    case "unreachable":
      return "REGISTRY_UNREACHABLE";
    case "unauthorized":
      return "REGISTRY_UNAUTHORIZED";
    case "invalid":
      return "REGISTRY_CONFIG_INVALID";
    case "unverified":
      return "REGISTRY_UNVERIFIED";
    default:
      return null;
  }
}

export function evaluateRegistry(
  probe: RegistryProbe,
  publishImage: boolean,
): { readonly registry: RegistryProbe; readonly blocker: BlockerCode | null } {
  const normalized =
    publishImage && probe.status === "unverified"
      ? probe
      : { ...probe, credentialPresent: publishImage ? probe.credentialPresent : false };
  return { registry: normalized, blocker: statusBlocker(normalized, publishImage) };
}
