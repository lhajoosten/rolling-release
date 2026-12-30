export class ForgeCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ForgeCursorError";
  }
}

export function forgeCursor(value: unknown, path: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > 512)
    throw new ForgeCursorError(`${path} must be a bounded cursor`);
  if (/\s|[\p{Cc}]/u.test(value) || /[?#/]/u.test(value))
    throw new ForgeCursorError(`${path} contains an unsafe cursor`);
  return value;
}
