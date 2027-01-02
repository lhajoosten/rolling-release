import assert from "node:assert/strict";
import { planCargoEcosystem } from "../src/domain/proposal/cargo-ecosystem.ts";

// Recompute the allowed byte edits from the immutable release parent. A valid
// version plus a matching manifest hash alone would also admit dependency edits.
export function verifyCargoLanding(
  paths: readonly string[],
  read: (path: string) => string,
  landing: (path: string) => string,
  currentVersion: string,
  nextVersion: string,
) {
  assert.match(currentVersion, /^\d+\.\d+\.\d+$/u);
  const expected = planCargoEcosystem({
    paths,
    read: (path) => (paths.includes(path) ? read(path) : null),
    root: "",
    currentVersion,
    nextVersion,
  });
  assert.deepEqual(expected.files.map((f) => f.path).toSorted(), ["Cargo.lock", "Cargo.toml"]);
  for (const file of expected.files)
    assert.ok(landing(file.path) === file.content, "Unexpected Cargo landing bytes");
}
