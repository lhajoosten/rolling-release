import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";

import { runCli } from "../src/cli/run.ts";
import { parseReleasePublicationInput } from "../src/domain/release/publication-parser.ts";
import { proposalFixture, repository } from "./helpers/proposal-fixture.ts";
import { publicationInput, writePublicationInput } from "./helpers/publication-fixture.ts";

async function invoke(
  root: string,
  evidencePath: string,
  inputPath: string,
  enableWrites: boolean,
): Promise<{ code: number; output: string; errors: string }> {
  let output = "";
  let errors = "";
  const code = await runCli(
    [
      "publish",
      "--json",
      "--repository",
      repository,
      "--evidence",
      evidencePath,
      "--input",
      inputPath,
      ...(enableWrites ? ["--enable-writes"] : []),
    ],
    {
      cwd: root,
      env: { TSS_TOKEN: "fixture-token" },
      stdout: (text) => {
        output += text;
      },
      stderr: (text) => {
        errors += text;
      },
    },
  );
  return { code, output, errors };
}

void test("M5 publish input parser accepts the immutable proposal and exact landing", () => {
  const result = parseReleasePublicationInput(publicationInput());

  assert.notEqual(result, null);
  if (result !== null) {
    assert.equal(result.proposal.head, "c".repeat(40));
    assert.equal(result.landing.parents.length, 2);
    assert.equal(result.expectedReleaseId, "release-1");
  }
});

void test("M5 publish CLI is disabled without explicit protected enablement", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const inputPath = await writePublicationInput(fixture.root);
    const result = await invoke(fixture.root, fixture.evidencePath, inputPath, false);

    assert.equal(result.code, 1);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).blockers[0].code, "PUBLICATION_WRITES_DISABLED");
  } finally {
    await fixture.cleanup();
  }
});

void test("M5 publish CLI fails closed when Source publication is unqualified", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const inputPath = await writePublicationInput(fixture.root);
    const result = await invoke(fixture.root, fixture.evidencePath, inputPath, true);

    assert.equal(result.code, 1);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).blockers[0].code, "PUBLICATION_UNSUPPORTED");
  } finally {
    await fixture.cleanup();
  }
});

void test("M5 publish CLI rejects malformed input without a raw stack trace", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const inputPath = await writePublicationInput(fixture.root);
    await writeFile(inputPath, "{}\n", "utf8");
    const result = await invoke(fixture.root, fixture.evidencePath, inputPath, true);

    assert.equal(result.code, 1);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).blockers[0].code, "LANDING_INVALID");
  } finally {
    await fixture.cleanup();
  }
});

void test("M5 publish CLI requires an input path", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    let errors = "";
    const code = await runCli(
      ["publish", "--repository", repository, "--evidence", fixture.evidencePath],
      {
        cwd: fixture.root,
        env: {},
        stdout: () => undefined,
        stderr: (text) => {
          errors += text;
        },
      },
    );

    assert.equal(code, 1);
    assert.match(errors, /Input is required/u);
  } finally {
    await fixture.cleanup();
  }
});
