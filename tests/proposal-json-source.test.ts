import assert from "node:assert/strict";
import { test } from "node:test";

import { jsonValueRange, replaceJsonValue } from "../src/domain/proposal/json-source.ts";

void test("json-source addresses nested value tokens byte-exactly", () => {
  const source = '{\n  "a": {\n    "b": "old"\n  },\n  "c": [1, 2]\n}\n';

  assert.deepEqual(jsonValueRange(source, ["a", "b"], "document"), {
    start: source.indexOf('"old"'),
    end: source.indexOf('"old"') + '"old"'.length,
  });
  assert.equal(
    replaceJsonValue(source, ["a", "b"], '"new"', "document"),
    source.replace('"old"', '"new"'),
  );
});

void test("json-source skips comments and returns null for absent paths", () => {
  const source = `{
  // leading comment
  "a": "value" /* trailing */,
  "b": 2
}
`;
  assert.ok(jsonValueRange(source, ["a"], "document"));
  assert.equal(jsonValueRange(source, ["missing"], "document"), null);
  assert.throws(
    () => replaceJsonValue(source, ["missing"], '"x"', "document"),
    /missing a required property/u,
  );
});

void test("json-source skips nested containers when addressing", () => {
  const source = '{"a": [1, {"b": 2}, [3]], "c": "target"}';
  const range = jsonValueRange(source, ["c"], "document");
  assert.ok(range);
  assert.equal(source.slice(range.start, range.end), '"target"');
});

void test("json-source rejects ambiguous or malformed documents", () => {
  assert.throws(
    () => jsonValueRange('{"a": 1, "a": 2}', ["a"], "document"),
    /duplicate "a" property/u,
  );
  assert.throws(() => jsonValueRange("[1, 2]", ["a"], "document"), /must be a JSON object/u);
  assert.throws(() => jsonValueRange('{"a" 1}', ["a"], "document"), /malformed property/u);
  assert.throws(() => jsonValueRange('{"a": ', ["a"], "document"), /is truncated/u);
  assert.throws(() => jsonValueRange('{"a": {"b": ', ["a", "b"], "document"), /is truncated/u);
});

void test("json-source tolerates trailing commas and rejects non-string keys", () => {
  assert.deepEqual(jsonValueRange('{"a": 1,}', ["a"], "document"), {
    start: '{"a": '.length,
    end: '{"a": '.length + 1,
  });
  // A number token where a key is expected is malformed, not guessable.
  assert.throws(
    () => jsonValueRange('{"a": 1, 2: 3}', ["b"], "document"),
    /non-string property key/u,
  );
});
