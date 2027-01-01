export function verifiedAzureIdentityDisplayName(
  value: unknown,
  expectedId: string,
): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const identity = Object.fromEntries(Object.entries(value));
  if (identity.id !== expectedId) return null;
  const name = identity.customDisplayName;
  if (typeof name !== "string" || !name.trim() || name.trim() !== name || /[\p{Cc}]/u.test(name))
    return null;
  return name;
}
