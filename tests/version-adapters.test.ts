import assert from "node:assert/strict";
import test from "node:test";
import { parseTOML, getStaticTOMLValue, traverseNodes } from "toml-eslint-parser";
import type { AST } from "toml-eslint-parser";
import {
  applyTextEdits,
  expectedVersion,
  jsonPropertyRange,
  keyPath,
  lockPackageVersion,
  lockPackages,
  record,
  updatePackageVersion,
  updatePyprojectVersion,
} from "../src/domain/versions/version-adapters.ts";

const plan = { currentVersion: "1.2.3", nextVersion: "1.3.0" };

void test("validates captured versions and explicit bootstrap versions", () => {
  assert.doesNotThrow(() => expectedVersion("1.2.3", plan, "manifest"));
  assert.doesNotThrow(() =>
    expectedVersion("0.1.0", { currentVersion: null, nextVersion: "1.0.0" }, "manifest"),
  );
  assert.doesNotThrow(() =>
    expectedVersion("0.0.0", { currentVersion: null, nextVersion: "1.0.0" }, "manifest"),
  );
  for (const value of ["0.2.0", "2.0.0", 1, null])
    assert.throws(
      () => expectedVersion(value, { currentVersion: null, nextVersion: "1.0.0" }, "manifest"),
      /captured current version/u,
    );
});

void test("updates package.json version without touching nested package versions", () => {
  const source =
    '{\n  "name": "widget",\n  "dependencies": {"pkg": {"version": "1.2.3"}},\n  "version": "1.2.3",\n  "private": true\n}\n';
  assert.deepEqual(updatePackageVersion(source, plan), {
    version: "1.2.3",
    content: source.replace('  "version": "1.2.3",', '  "version": "1.3.0",'),
  });
  assert.equal(
    updatePackageVersion(source, { currentVersion: "1.2.3", nextVersion: null }).content,
    source,
  );
  assert.throws(() => updatePackageVersion("not-json", plan), /valid JSON/u);
  for (const invalid of ["[]", "{}", '{"version": 1}'])
    assert.throws(() => updatePackageVersion(invalid, plan), /string version|match the captured/u);
  assert.throws(
    () => updatePackageVersion('{"version":"1.2.3","version":"1.2.3"}', plan),
    /exactly one version property/u,
  );
});

void test("locates JSON property ranges and handles duplicate or missing properties", () => {
  const source = '{"outer":{"version":"9.9.9"},"version":"1.2.3","list":["x",1,true,null]}';
  const range = jsonPropertyRange(source, "version", "fixture");
  assert.deepEqual(range, { start: source.indexOf('"1.2.3"'), end: source.indexOf('"1.2.3"') + 7 });
  assert.equal(jsonPropertyRange(source, "missing", "fixture"), null);
  assert.throws(
    () => jsonPropertyRange('{"x":1,"x":2}', "x", "fixture"),
    /exactly one x property/u,
  );
  assert.equal(jsonPropertyRange("{}", "", "fixture"), null);
});

void test("provides TOML helpers and structured text edits", () => {
  const ast = parseTOML('[project]\ndependency = { name = "a" }\n"quoted" = "b"\n');
  const data = getStaticTOMLValue(ast);
  assert.equal(record(data), true);
  assert.equal(record([]), false);
  assert.equal(record(null), false);
  assert.equal(record("text"), false);
  const table = ast.body[0].body[0];
  assert.ok(table?.type === "TOMLTable");
  const keyValue = table.body[0];
  assert.ok(keyValue?.type === "TOMLKeyValue");
  assert.deepEqual(keyPath(keyValue), ["project", "dependency"]);
  const top = parseTOML('quoted = "b"\n');
  const topLevel = top.body[0].body[0];
  assert.ok(topLevel?.type === "TOMLKeyValue");
  assert.deepEqual(keyPath(topLevel), ["quoted"]);
  const inline = parseTOML('outer = { inner = { value = "x" } }\n');
  let nested: AST.TOMLKeyValue | undefined;
  traverseNodes(inline, {
    enterNode(node) {
      if (node.type === "TOMLKeyValue" && node.parent.type === "TOMLInlineTable") nested = node;
    },
    leaveNode() {},
  });
  assert.ok(nested);
  assert.deepEqual(keyPath(nested), ["outer", "inner", "value"]);
  const array = parseTOML('outer = [{ value = "x" }]\n');
  let unsupportedParent: AST.TOMLKeyValue | undefined;
  traverseNodes(array, {
    enterNode(node) {
      if (
        node.type === "TOMLKeyValue" &&
        node.parent.type === "TOMLInlineTable" &&
        node.parent.parent.type === "TOMLArray"
      )
        unsupportedParent = node;
    },
    leaveNode() {},
  });
  assert.ok(unsupportedParent);
  assert.deepEqual(keyPath(unsupportedParent), []);
  assert.equal(
    applyTextEdits("abcdef", [
      { start: 1, end: 2, replacement: "X" },
      { start: 4, end: 5, replacement: "Y" },
    ]),
    "aXcdYf",
  );
  assert.deepEqual(lockPackages({ package: [{ name: "a" }] }, "missing"), [{ name: "a" }]);
  assert.throws(() => lockPackages({}, "missing package list"), /missing package list/u);
});

void test("updates static Python versions across project and Poetry layouts", () => {
  const project = '# keep\n[project]\nname = "app"\nversion = "1.2.3" # comment\n';
  assert.deepEqual(updatePyprojectVersion(project, plan), {
    version: "1.2.3",
    content: project.replace('"1.2.3"', '"1.3.0"'),
  });
  const poetry = "[tool.poetry]\nname = 'app'\nversion = '1.2.3'\n";
  assert.equal(
    updatePyprojectVersion(poetry, plan).content,
    "[tool.poetry]\nname = 'app'\nversion = '1.3.0'\n",
  );
  const multi = "[project]\nversion = '''1.2.3'''\n[tool.poetry]\nversion = \"1.2.3\"\n";
  const updated = updatePyprojectVersion(multi, plan).content;
  assert.match(updated, /version = '''1\.3\.0'''/u);
  assert.match(updated, /version = "1\.3\.0"/u);
  const longQuote = '[project]\nversion = """1.2.3"""\n';
  assert.equal(
    updatePyprojectVersion(longQuote, plan).content,
    '[project]\nversion = """1.3.0"""\n',
  );
  assert.equal(
    updatePyprojectVersion(project, { currentVersion: "1.2.3", nextVersion: null }).content,
    project,
  );
});

void test("rejects malformed, dynamic, missing or disagreeing Python versions", () => {
  const cases: readonly [string, RegExp][] = [
    ["not toml", /valid TOML/u],
    ['[project]\ndynamic = ["version"]\nversion = "1.2.3"\n', /Dynamic Python versions/u],
    ["[project]\nname = 'app'\n", /requires static/u],
    ["[project]\nversion = 1\n", /captured current version/u],
    ['[project]\nversion = "1.2.2"\n', /captured current version/u],
  ];
  for (const [source, pattern] of cases)
    assert.throws(() => updatePyprojectVersion(source, plan), pattern, source);
  assert.throws(
    () =>
      updatePyprojectVersion('[project]\nversion = "0.0.0"\n[tool.poetry]\nversion = "0.1.0"\n', {
        currentVersion: null,
        nextVersion: "1.0.0",
      }),
    /fields disagree/u,
  );
  const ast = parseTOML('[package]\nname = "a"\n');
  assert.throws(
    () => lockPackageVersion(ast, 0, "missing table", "missing version"),
    /missing table/u,
  );
  const missingVersion = parseTOML('[[package]]\nname = "a"\n');
  assert.throws(
    () => lockPackageVersion(missingVersion, 0, "missing table", "missing version"),
    /missing version/u,
  );
  const nonString = parseTOML("[[package]]\nversion = 1\n");
  assert.throws(
    () => lockPackageVersion(nonString, 0, "missing table", "missing version"),
    /missing version/u,
  );
  const valid = parseTOML('[[package]]\nversion = "1.2.3"\n');
  assert.equal(getStaticTOMLValue(lockPackageVersion(valid, 0, "table", "version")), "1.2.3");
});
