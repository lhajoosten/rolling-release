import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseDoctorArguments,
  parsePlanArguments,
  parseProposeArguments,
} from "../src/cli/arguments.ts";
import { runCli } from "../src/cli/run.ts";

await test("Shared command options preserve order, repeated values and command-specific errors", () => {
  for (const parse of [parseDoctorArguments, parsePlanArguments, parseProposeArguments]) {
    const result = parse(["--json", "--root", "a", "--repository", "x/y", "--root", "b", "-h"]);
    assert.ok(result.ok);
    assert.deepEqual(
      [result.options.root, result.options.repository, result.options.help, result.options.json],
      ["b", "x/y", true, true],
    );
    const expected =
      parse === parsePlanArguments ? "--root requires a path or value" : "--root requires a path";
    assert.deepEqual(parse(["--root", "--help"]), { ok: false, error: expected });
  }
  assert.equal(parseDoctorArguments(["--live"]).ok, false);
  assert.equal(parseProposeArguments(["--live"]).ok, false);
  assert.equal(parsePlanArguments(["--write"]).ok, false);
  assert.equal(parsePlanArguments(["--live"]).ok, true);
});

await test("Invalid repository stops each command before reading evidence or generating files", async () => {
  for (const command of ["doctor", "plan", "propose"]) {
    const errors: string[] = [];
    const code = await runCli([command, "--repository", "invalid"], {
      env: {},
      stdout: () => assert.fail(),
      stderr: (line) => errors.push(line),
    });
    assert.equal(code, 1);
    assert.deepEqual(errors, ["Repository must be an exact owner/name value.\n"]);
  }
});
