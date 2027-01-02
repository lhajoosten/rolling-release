import assert from "node:assert/strict";

// The protected caller chooses an enrolled repository. Never infer authority
// from the checkout, a proposal, a PR sender or a repository-owned config.
const targets = /** @type {const} */ ([
  {
    repo: "lhajoosten/rolling-release",
    id: "d980dbb9-ab0a-4bab-a390-280d782b5072",
    ecosystem: "node",
    merger: "lhajoosten",
  },
  {
    repo: "lhajoosten/upkeep-bot",
    id: "03ca10fc-3610-4ac7-8a2c-165105913f5a",
    ecosystem: "cargo",
    merger: "lhajoosten",
  },
  {
    repo: "lhajoosten/lint-gate",
    id: "0a40afb9-4aa3-4528-b69b-c4baccd57af0",
    ecosystem: "cargo",
    merger: "lhajoosten",
  },
]);
/** @typedef {typeof targets[number]} Target */
/** @param {string} [name] */
export function sourceTarget(name = targets[0].repo) {
  const target = targets.find((t) => t.repo === name);
  assert.ok(target, "Unknown Source release target");
  return target;
}

/** @param {Target} target @param {unknown} scope @param {unknown} validation */
export function releaseFiles(target, scope, validation) {
  const cargo = target.ecosystem === "cargo";
  assert.deepEqual(scope, { node: cargo ? null : "", python: null, cargo: cargo ? "" : null });
  assert.deepEqual(validation, [
    {
      ecosystem: target.ecosystem,
      command: cargo
        ? "cargo metadata --locked --offline --format-version 1"
        : "pnpm install --frozen-lockfile --offline --ignore-scripts --ignore-pnpmfile",
      ok: true,
      detail: "completed",
    },
  ]);
  return cargo ? ["CHANGELOG.md", "Cargo.lock", "Cargo.toml"] : ["CHANGELOG.md", "package.json"];
}

/** @param {Target} target @param {string} source @param {string} head @param {string} digest */
export function proposalProof(target, source, head, digest) {
  const prefix =
    target.ecosystem === "node" ? "RR_PROPOSAL_READY" : "RR_PROPOSAL_READY " + target.repo;
  return [prefix, source, head, digest].join(" ");
}

/** @param {string} log @param {string} proof */
export function verifyRunLog(log, proof) {
  const lines = log.split("\n").filter((line) => line.includes("\tRR_PROPOSAL_READY "));
  assert.ok(
    lines.length === 1 &&
      lines[0] === "plan\tGenerate the proposal using the protected Source transport\t" + proof,
    "Unexpected protected Source proof",
  );
}
