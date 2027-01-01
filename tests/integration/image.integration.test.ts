import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { proposalFixture, repository } from "../helpers/proposal-fixture.ts";

const cli =
  process.env.RR_TEST_PACKED_CLI ??
  fileURLToPath(new URL("../../dist/src/cli.js", import.meta.url));

function imageInput(fixture: {
  readonly source: string;
  readonly git: (...args: string[]) => string;
}): unknown {
  const tree = fixture.git("rev-parse", "HEAD^{tree}");
  return {
    release: {
      schema: 1,
      id: `sha256:${"1".repeat(64)}`,
      repository,
      proposalId: `sha256:${"2".repeat(64)}`,
      tag: "v1.3.0",
      targetOid: fixture.source,
      notes: "notes",
      releaseName: "v1.3.0",
      expectedReleaseId: "release-1",
      landingSha: fixture.source,
      landingTree: tree,
      mergeMethod: "squash",
    },
    build: {
      repository,
      releaseId: "release-1",
      tag: "v1.3.0",
      targetOid: fixture.source,
      sourceTree: tree,
      dockerfile: "Dockerfile",
      platform: "linux/amd64",
      buildInputs: ["Dockerfile"],
      archiveSha256: "d".repeat(64),
      expectedDigest: `sha256:${"c".repeat(64)}`,
      imageRepository: "https://registry.example.test/team/widget",
      runtimeVersion: "1.3.0",
    },
  };
}

async function invoke(
  root: string,
  evidencePath: string,
  inputPath: string,
  enableWrites: boolean,
): Promise<{ code: number; output: string; errors: string }> {
  const args = [
    cli,
    "image",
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

void test("M6 packaged CLI keeps image publication disabled or fail-closed", async () => {
  const disabledFixture = await proposalFixture({ versions: false });
  try {
    const inputPath = join(disabledFixture.root, "image-input.json");
    await writeFile(inputPath, JSON.stringify(imageInput(disabledFixture)), "utf8");
    const disabled = await invoke(
      disabledFixture.root,
      disabledFixture.evidencePath,
      inputPath,
      true,
    );
    assert.equal(disabled.code, 1);
    assert.equal(JSON.parse(disabled.output).blockers[0].code, "IMAGE_DISABLED");
  } finally {
    await disabledFixture.cleanup();
  }

  const unsupportedFixture = await proposalFixture({
    versions: false,
    config: '{"publishImage":true}\n',
  });
  try {
    const inputPath = join(unsupportedFixture.root, "image-input.json");
    await writeFile(inputPath, JSON.stringify(imageInput(unsupportedFixture)), "utf8");
    const unsupported = await invoke(
      unsupportedFixture.root,
      unsupportedFixture.evidencePath,
      inputPath,
      true,
    );
    assert.equal(unsupported.code, 1);
    assert.equal(unsupported.errors, "");
    assert.equal(JSON.parse(unsupported.output).blockers[0].code, "IMAGE_UNSUPPORTED");
  } finally {
    await unsupportedFixture.cleanup();
  }
});
