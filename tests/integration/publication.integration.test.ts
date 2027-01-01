import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { proposalFixture, repository } from "../helpers/proposal-fixture.ts";
import { writePublicationInput } from "../helpers/publication-fixture.ts";

const cli =
  process.env.RR_TEST_PACKED_CLI ??
  fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));

async function invoke(
  root: string,
  evidencePath: string,
  inputPath: string,
  enableWrites: boolean,
): Promise<{ code: number; output: string; errors: string }> {
  const args = [
    cli,
    "publish",
    "--json",
    "--repository",
    repository,
    "--evidence",
    evidencePath,
    "--input",
    inputPath,
    ...(enableWrites ? ["--enable-writes"] : []),
  ];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, args, { cwd: root, timeout: 45_000 }, (error, stdout, stderr) => {
      if (stderr || (error && error.code !== 1)) reject(new Error(stderr || error?.message));
      else resolve({ code: error ? 1 : 0, output: stdout, errors: stderr });
    });
  });
}

void test("M5 packaged CLI keeps publication disabled or fail-closed without a qualified Source writer", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const inputPath = await writePublicationInput(fixture.root);
    const disabled = await invoke(fixture.root, fixture.evidencePath, inputPath, false);
    assert.equal(disabled.code, 1);
    assert.equal(JSON.parse(disabled.output).blockers[0].code, "PUBLICATION_WRITES_DISABLED");

    const unsupported = await invoke(fixture.root, fixture.evidencePath, inputPath, true);
    assert.equal(unsupported.code, 1);
    assert.equal(unsupported.errors, "");
    assert.equal(JSON.parse(unsupported.output).blockers[0].code, "PUBLICATION_UNSUPPORTED");
  } finally {
    await fixture.cleanup();
  }
});
