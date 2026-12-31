import { VersionScopeError } from "./errors.ts";

/**
 * Byte-preserving edits for JSON and JSONC sources (Bun text locks may contain
 * comments and trailing commas). Only the addressed value token is replaced;
 * every other byte of the document survives.
 */

export interface JsonValueRange {
  readonly start: number;
  readonly end: number;
}

type Token = { readonly value: string; readonly start: number; readonly end: number };
type Cursor = { index: number };

const tokenPattern =
  /"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|[{}[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|\s+/gu;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  for (const match of source.matchAll(tokenPattern)) {
    const value = match[0];
    if (value.trim() === "" || value.startsWith("//") || value.startsWith("/*")) continue;
    tokens.push({ value, start: match.index, end: match.index + value.length });
  }
  return tokens;
}

function unsupported(label: string, detail: string): VersionScopeError {
  return new VersionScopeError("layout-unsupported", `${label} ${detail}.`);
}

function next(tokens: readonly Token[], cursor: Cursor, label: string): Token {
  const token = tokens[cursor.index];
  if (token === undefined) throw unsupported(label, "is truncated");
  cursor.index++;
  return token;
}

function containerDepth(token: string): number {
  if (token === "{" || token === "[") return 1;
  if (token === "}" || token === "]") return -1;
  return 0;
}

function skipValue(tokens: readonly Token[], cursor: Cursor, label: string): void {
  const token = tokens[cursor.index];
  if (token === undefined) throw unsupported(label, "is truncated");
  if (token.value === "{" || token.value === "[") {
    let depth = 0;
    do {
      const current = next(tokens, cursor, label);
      depth += containerDepth(current.value);
    } while (depth > 0);
    return;
  }
  cursor.index++;
}

function keyName(token: Token, label: string): string {
  if (!token.value.startsWith('"')) throw unsupported(label, "has a non-string property key");
  if (
    token.value.length < 2 ||
    token.value[0] !== '"' ||
    token.value[token.value.length - 1] !== '"'
  )
    throw unsupported(label, "has a non-string property key");
  const key: unknown = JSON.parse(token.value);
  if (typeof key !== "string") throw unsupported(label, "has a non-string property key");
  return key;
}

function readKey(tokens: readonly Token[], cursor: Cursor, label: string): string {
  const keyToken = next(tokens, cursor, label);
  const key = keyName(keyToken, label);
  const colon = tokens[cursor.index];
  if (colon?.value !== ":") throw unsupported(label, "has a malformed property");
  cursor.index++;
  return key;
}

function readRange(tokens: readonly Token[], cursor: Cursor, label: string): JsonValueRange {
  const value = tokens[cursor.index];
  if (!value) throw unsupported(label, "is truncated");
  cursor.index++;
  return { start: value.start, end: value.end };
}

function atObjectEnd(tokens: readonly Token[], cursor: Cursor, label: string): boolean {
  if (tokens[cursor.index]?.value === ",") cursor.index++;
  const peek = tokens[cursor.index];
  if (!peek) throw unsupported(label, "is truncated");
  return peek.value === "}";
}

function parseObject(
  tokens: readonly Token[],
  cursor: Cursor,
  path: readonly string[],
  label: string,
): JsonValueRange | null {
  const open = tokens[cursor.index];
  if (open === undefined) throw unsupported(label, "is truncated");
  if (open.value !== "{") throw unsupported(label, "must be a JSON object");
  cursor.index++;
  const [head, ...rest] = path;
  let matches = 0;
  let result: JsonValueRange | null = null;
  for (;;) {
    if (atObjectEnd(tokens, cursor, label)) break;
    const key = readKey(tokens, cursor, label);
    if (key !== head) {
      skipValue(tokens, cursor, label);
      continue;
    }
    matches++;
    if (matches > 1) throw unsupported(label, `has a duplicate ${JSON.stringify(key)} property`);
    result =
      rest.length === 0
        ? readRange(tokens, cursor, label)
        : parseObject(tokens, cursor, rest, `${label} ${JSON.stringify(key)}`);
  }
  cursor.index++;
  return result;
}

/**
 * Find the value token at an object path such as ["packages", "", "version"].
 * Returns null when the path is absent. Structurally malformed documents are
 * rejected instead of guessed; callers validate document syntax first.
 */
export function jsonValueRange(
  source: string,
  path: readonly string[],
  label: string,
): JsonValueRange | null {
  const tokens = tokenize(source);
  const cursor: Cursor = { index: 0 };
  return parseObject(tokens, cursor, path, label);
}

/** Replace the value token at an object path, preserving every other byte. */
export function replaceJsonValue(
  source: string,
  path: readonly string[],
  replacement: string,
  label: string,
): string {
  const range = jsonValueRange(source, path, label);
  if (range === null) throw unsupported(label, "is missing a required property");
  return source.slice(0, range.start) + replacement + source.slice(range.end);
}
