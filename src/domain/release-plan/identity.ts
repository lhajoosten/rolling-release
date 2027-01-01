import type { ReleasePlanProvider } from "./model.ts";

export function repositoryIdentity(value: unknown, provider: ReleasePlanProvider): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  return (
    parts.length === (provider === "ado" ? 3 : 2) &&
    parts.every(
      (part) =>
        /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(part) && !part.endsWith(".") && !part.includes(".."),
    )
  );
}

export function branchIdentity(ref: string) {
  return (
    ref.length > 0 &&
    ref !== "@" &&
    !ref.startsWith("-") &&
    !ref.endsWith(".") &&
    !ref.includes("..") &&
    !ref.includes("@{") &&
    !/[\p{Cc} ~^:?*[\\]/u.test(ref) &&
    ref
      .split("/")
      .every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"))
  );
}
