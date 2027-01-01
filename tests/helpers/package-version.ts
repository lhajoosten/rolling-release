import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export function assertPackageVersion(output: string): void {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  assert.ok(manifest && typeof manifest === "object" && "version" in manifest);
  const version = manifest.version;
  if (typeof version !== "string") throw new Error("Missing package version");
  assert.match(version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-rc\.[1-9]\d*)?$/u);
  assert.equal(output, version + "\n");
}
