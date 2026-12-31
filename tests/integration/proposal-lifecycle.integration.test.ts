import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { proposalFixture, repository } from "../helpers/proposal-fixture.ts";

const cli =
  process.env.RR_TEST_PACKED_CLI ??
  fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));

async function invoke(fixture: Awaited<ReturnType<typeof proposalFixture>>, write: boolean) {
  const args = [
    cli,
    "propose",
    "--json",
    "--repository",
    repository,
    "--evidence",
    fixture.evidencePath,
    ...(write ? ["--write", "--enable-writes"] : ["--write"]),
  ];
  return new Promise<{ code: number; output: string; errors: string }>((resolve, reject) => {
    execFile(
      process.execPath,
      args,
      { cwd: fixture.root, timeout: 45_000 },
      (error, stdout, stderr) => {
        if (stderr || (error && error.code !== 1)) reject(new Error(stderr || error?.message));
        else resolve({ code: error ? 1 : 0, output: stdout, errors: stderr });
      },
    );
  });
}

void test("M4 packaged CLI keeps hosted writes disabled or fail-closed without a qualified Source writer", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const disabled = await invoke(fixture, false);
    assert.equal(disabled.code, 1);
    assert.equal(JSON.parse(disabled.output).blockers[0].code, "WRITES_DISABLED");

    const unsupported = await invoke(fixture, true);
    assert.equal(unsupported.code, 1);
    assert.equal(unsupported.errors, "");
    assert.equal(JSON.parse(unsupported.output).blockers[0].code, "PROPOSAL_WRITE_UNSUPPORTED");
  } finally {
    await fixture.cleanup();
  }
});
