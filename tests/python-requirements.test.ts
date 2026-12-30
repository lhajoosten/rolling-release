import assert from "node:assert/strict";
import test from "node:test";
import {
  updateProjectRequirements,
  updateUvLockRequirements,
  updateUvRequirements,
  uvSources,
} from "../src/domain/versions/python-requirements.ts";

void test("uv member sources inherit root declarations and shadow normalized names", () => {
  const root = "[tool.uv.sources]\nBeta_Pkg = { workspace = true }\ngamma = { workspace = true }\n";
  const member =
    '[project]\ndependencies = ["beta.pkg>=1.2.3", "gamma>=1.2.3", "delta>=1.2.3"]\n[tool.uv.sources]\nGAMMA = { index = "external" }\n';
  assert.equal(
    updateUvRequirements(
      member,
      new Set(["beta-pkg", "gamma", "delta"]),
      "1.2.3",
      "1.3.0",
      uvSources(root),
    ),
    member.replace("beta.pkg>=1.2.3", "beta.pkg>=1.3.0"),
  );
});

void test("uv handles source arrays and rejects ambiguous versioned requirements", () => {
  const names = new Set(["beta"]);
  const member = '[project]\ndependencies = ["beta>=1.2.3"]\n';
  const allLocal = uvSources("[tool.uv.sources]\nbeta = [{ workspace = true }]\n");
  assert.equal(
    updateUvRequirements(member, names, "1.2.3", "1.3.0", allLocal),
    member.replace("1.2.3", "1.3.0"),
  );
  const mixed = uvSources(
    '[tool.uv.sources]\nbeta = [{ workspace = true }, { index = "external" }]\n',
  );
  assert.throws(
    () => updateUvRequirements(member, names, "1.2.3", "1.3.0", mixed),
    /Ambiguous uv workspace sources/u,
  );
  const externalOverride = `${member}[tool.uv.sources]\nBETA = [{ index = "external" }]\n`;
  assert.equal(
    updateUvRequirements(externalOverride, names, "1.2.3", "1.3.0", mixed),
    externalOverride,
  );
  const unversioned = member.replace(">=1.2.3", "");
  assert.equal(updateUvRequirements(unversioned, names, "1.2.3", "1.3.0", mixed), unversioned);
  for (const qualifier of [
    'marker = "sys_platform == \\"linux\\""',
    'extra = "test"',
    'group = "dev"',
  ]) {
    const conditional = uvSources(`[tool.uv.sources]\nbeta = { workspace = true, ${qualifier} }\n`);
    assert.throws(
      () => updateUvRequirements(member, names, "1.2.3", "1.3.0", conditional),
      /Ambiguous uv workspace sources/u,
    );
  }
});

void test("uv source maps are empty without uv metadata and reject unknown members", () => {
  assert.deepEqual([...uvSources('[project]\nname = "app"\n')], []);
  assert.deepEqual([...uvSources("[tool]\nuv = true\n")], []);
  assert.throws(
    () =>
      updateUvRequirements(
        '[project]\ndependencies = ["beta>=1.2.3"]\n',
        new Set(["alpha"]),
        "1.2.3",
        "1.3.0",
        uvSources("[tool.uv.sources]\nbeta = { workspace = true }\n"),
      ),
    /Unknown uv workspace dependency/u,
  );
});

void test("project requirement updates touch only verified local names and preserve markers", () => {
  const source =
    '[project]\ndependencies = [\n  "beta>=1.2.3; python_version >= \'3.10\'",\n  "betax>=1.2.3",\n  "beta>=1.2.34",\n  "other==1.2.3",\n  3,\n] # keep 1.2.3\n[project.optional-dependencies]\ntest = ["Beta_Pkg>=1.2.3"]\n[dependency-groups]\ndev = ["beta>=1.2.3"]\n[tool.poetry.dependencies]\nbeta = ">=1.2.3"\n';
  const updated = updateProjectRequirements(
    source,
    new Set(["beta", "beta-pkg"]),
    "1.2.3",
    "1.3.0",
  );
  assert.match(updated, /"beta>=1\.3\.0; python_version >= '3\.10'"/u);
  assert.match(updated, /"betax>=1\.2\.3"/u);
  assert.match(updated, /"beta>=1\.2\.34"/u);
  assert.match(updated, /"other==1\.2\.3"/u);
  assert.match(updated, /# keep 1\.2\.3/u);
  assert.match(updated, /test = \["Beta_Pkg>=1\.3\.0"\]/u);
  assert.match(updated, /dev = \["beta>=1\.3\.0"\]/u);
  assert.match(updated, /\[tool\.poetry\.dependencies\]\nbeta = ">=1\.2\.3"/u);
  assert.equal(updateProjectRequirements(source, new Set(), "1.2.3", "1.3.0"), source);
  assert.throws(
    () => updateProjectRequirements(source, new Set(["beta"]), "1.2.3", "1.3.0", new Set(["beta"])),
    /Ambiguous uv workspace sources/u,
  );
  assert.equal(
    updateProjectRequirements(
      '[project]\ndependencies = ["beta"]\n',
      new Set(["beta"]),
      "1.2.3",
      "1.3.0",
      new Set(["beta"]),
    ),
    '[project]\ndependencies = ["beta"]\n',
  );
});

void test("uv lock requirement metadata changes only editable or virtual members", () => {
  const source =
    'version = 1\n\n[[package]]\nname = "alpha"\nversion = "1.2.3"\n[package.metadata]\nrequires-dist = [\n  { name = "beta", editable = "packages/beta", specifier = ">=1.2.3" },\n  { name = "beta", virtual = "packages/beta", specifier = ">=1.2.3" },\n  { name = "other", specifier = "==1.2.3" },\n  { name = "beta", editable = "packages/other", specifier = ">=1.2.3" },\n  { specifier = 3 },\n  "not-a-table",\n]\n[other]\nrequires-dist = ["ignored"]\n';
  const updated = updateUvLockRequirements(
    source,
    new Map([["beta", { path: "packages/beta" }]]),
    "1.2.3",
    "1.3.0",
  );
  assert.match(updated, /editable = "packages\/beta", specifier = ">=1\.3\.0"/u);
  assert.match(updated, /virtual = "packages\/beta", specifier = ">=1\.3\.0"/u);
  assert.match(updated, /name = "other", specifier = "==1\.2\.3"/u);
  assert.match(updated, /editable = "packages\/other", specifier = ">=1\.2\.3"/u);
  assert.equal(updateUvLockRequirements(source, new Map(), "1.2.3", "1.3.0"), source);
});
