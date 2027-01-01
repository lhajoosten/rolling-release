/** JSON.parse checks syntax but silently retains the last duplicate key.
 * Scan the validated tokens too, decoding escapes before comparing each object's keys. */
export function parseUniqueJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const stack: Set<string>[] = [];
  for (const token of text.matchAll(/("(?:[^"\\]|\\.)*")\s*(:)?|[{}]/gu)) {
    if (token[0] === "{") stack.push(new Set());
    else if (token[0] === "}") stack.pop();
    else if (token[2] && token[1]) {
      const key: unknown = JSON.parse(token[1]);
      const keys = stack.at(-1);
      if (typeof key !== "string" || !keys || keys.has(key)) throw new Error("Duplicate JSON key");
      keys.add(key);
    }
  }
  return value;
}
