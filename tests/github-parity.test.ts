import assert from "node:assert/strict";
import test from "node:test";

import { parseReleasePlanEvidence } from "../src/domain/release-plan/evidence.ts";
import { renderReleaseNotes } from "../src/domain/release-plan/planner.ts";
import type { ReleasePlanChange } from "../src/domain/release-plan/model.ts";
import { proposalFixture, repository, runProposal } from "./helpers/proposal-fixture.ts";
import { readFile, writeFile } from "node:fs/promises";
import { runCli } from "../src/cli/run.ts";
import { configuredProvider } from "../src/cli/compose.ts";

void test("M7 GitHub evidence uses the shared schema without changing Source replay", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const evidence: unknown = JSON.parse(await readFile(fixture.evidencePath, "utf8"));
    if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence))
      throw new Error("fixture evidence is not an object");
    const github = { ...evidence, provider: "github" };

    const parsed = parseReleasePlanEvidence(github);
    assert.notEqual(parsed, null);
    if (parsed !== null) assert.equal(parsed.provider, "github");
    assert.throws(() => parseReleasePlanEvidence({ ...github, provider: "ado" }), /provider/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("M7 fixed release presentation uses native GitHub identities", () => {
  const change: ReleasePlanChange = {
    pullRequest: 41,
    commitSha: "a".repeat(40),
    subject: "feat(export): add CSV export",
    author: "alice",
    section: "features",
    breaking: false,
    bump: 2,
  };

  const notes = renderReleaseNotes({
    repository,
    version: "1.3.0",
    date: "2026-12-31",
    changes: [change],
    requiredActions: [],
    provider: "github",
  });

  assert.match(notes, /https:\/\/github\.com\/acme\/widget\/pull\/41/u);
  assert.match(notes, /https:\/\/github\.com\/alice/u);
  assert.doesNotMatch(notes, /source\.tanstack\.com/u);
});

void test("M7 captured GitHub evidence retains its provider through the public plan CLI", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const evidence: unknown = JSON.parse(await readFile(fixture.evidencePath, "utf8"));
    if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence))
      throw new Error("fixture evidence is not an object");
    fixture.git("remote", "set-url", "origin", "https://github.com/" + repository + ".git");
    const path = `${fixture.evidencePath}.github`;
    await writeFile(path, JSON.stringify({ ...evidence, provider: "github" }), "utf8");
    const output: string[] = [];
    const errors: string[] = [];

    const exitCode = await runCli(
      ["plan", "--json", "--repository", repository, "--evidence", path],
      {
        cwd: fixture.root,
        env: {},
        stdout: (text) => output.push(text),
        stderr: (text) => errors.push(text),
      },
    );

    assert.equal(exitCode, 0, errors.join(""));
    const plan = JSON.parse(output.join(""));
    assert.equal(plan.provider, "github");
    assert.match(plan.notes, /https:\/\/github\.com\/acme\/widget\/pull\/41/u);
  } finally {
    await fixture.cleanup();
  }
});

void test("M7 GitHub evidence cannot authorize hosted writes through Source composition", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const evidence: unknown = JSON.parse(await readFile(fixture.evidencePath, "utf8"));
    if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence))
      throw new Error("fixture evidence is not an object");
    fixture.git("remote", "set-url", "origin", "https://github.com/" + repository + ".git");
    const path = `${fixture.evidencePath}.github-write`;
    await writeFile(path, JSON.stringify({ ...evidence, provider: "github" }), "utf8");
    const commands = [
      ["propose", "--write", "--enable-writes", "--json"],
      ["publish", "--json"],
      ["image", "--json"],
    ];
    for (const command of commands) {
      const output: string[] = [];
      const errors: string[] = [];
      const exitCode = await runCli(
        [
          ...command,
          "--repository",
          repository,
          "--evidence",
          path,
          ...(command[0] === "propose" ? [] : ["--input", "unused"]),
        ],
        {
          cwd: fixture.root,
          env: {},
          stdout: (text) => output.push(text),
          stderr: (text) => errors.push(text),
        },
      );
      assert.equal(exitCode, 1, command[0]);
      assert.match(errors.join(""), /unsupported/u, command[0]);
      assert.deepEqual(output, [], command[0]);
    }
  } finally {
    await fixture.cleanup();
  }
});

void test("M7 local proposal records retain the GitHub provider", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const evidence: unknown = JSON.parse(await readFile(fixture.evidencePath, "utf8"));
    if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence))
      throw new Error("fixture evidence is not an object");
    fixture.git("remote", "set-url", "origin", "https://github.com/" + repository + ".git");
    const path = `${fixture.evidencePath}.github-proposal`;
    await writeFile(path, JSON.stringify({ ...evidence, provider: "github" }), "utf8");

    const result = await runProposal(fixture, "github-output", path);
    assert.equal(result.exitCode, 0, result.errors);
    const review = JSON.parse(
      await readFile(`${result.outputPath}/.rolling-release/review.json`, "utf8"),
    );
    assert.equal(review.provider, "github");
  } finally {
    await fixture.cleanup();
  }
});

void test("M7 provider selection is explicit and GitHub Actions cannot silently fall back", () => {
  assert.equal(
    configuredProvider({ GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repository }),
    "github",
  );
  assert.equal(configuredProvider({ ROLLING_RELEASE_PROVIDER: "source" }), "source");
  assert.equal(configuredProvider({ ROLLING_RELEASE_PROVIDER: "ado" }), "ado");
});
