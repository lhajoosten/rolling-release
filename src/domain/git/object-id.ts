export type GitObjectFormat = "sha1" | "sha256";

export function isFullGitObjectId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value)
  );
}

export function gitObjectFormat(value: unknown): GitObjectFormat | null {
  if (!isFullGitObjectId(value)) return null;
  return value.length === 40 ? "sha1" : "sha256";
}
