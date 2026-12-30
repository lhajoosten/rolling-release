import assert from "node:assert/strict";
import test from "node:test";
import { updateNpmLockVersion } from "../src/domain/versions/npm-version.ts";

const plan = { currentVersion: "1.2.3", nextVersion: "1.3.0" };

function lockV3(version = "1.2.3", rootVersion = version) {
  return `${JSON.stringify(
    {
      name: "widget",
      version,
      lockfileVersion: 3,
      packages: {
        "": { name: "widget", version: rootVersion },
        "node_modules/dep": { version: "1.2.3" },
      },
    },
    null,
    2,
  )}\n`;
}

void test("updates root and packages root versions while preserving nested versions", () => {
  const source = lockV3();
  const result = updateNpmLockVersion(source, "package-lock.json", "1.2.3", plan);
  assert.equal(
    result,
    source
      .replace('"version": "1.2.3"', '"version": "1.3.0"')
      .replace('"version": "1.2.3"', '"version": "1.3.0"'),
  );
  assert.equal(
    updateNpmLockVersion(source, "package-lock.json", "1.2.3", {
      currentVersion: "1.2.3",
      nextVersion: null,
    }),
    source,
  );
  assert.equal(
    updateNpmLockVersion(source, "package-lock.json", "1.2.3", {
      currentVersion: "1.2.3",
      nextVersion: "1.2.3",
    }),
    source,
  );
});

void test("updates format 1 locks without package entries", () => {
  const source =
    '{\n  "name": "widget",\n  "version": "1.2.3",\n  "lockfileVersion": 1,\n  "dependencies": {"dep": {"version": "1.2.3"}}\n}\n';
  assert.equal(
    updateNpmLockVersion(source, "npm-shrinkwrap.json", "1.2.3", plan),
    source.replace('"version": "1.2.3"', '"version": "1.3.0"'),
  );
});

void test("rejects malformed, unsupported and stale lockfiles", () => {
  assert.throws(
    () => updateNpmLockVersion("not-json", "package-lock.json", "1.2.3", plan),
    /valid JSON/u,
  );
  for (const value of ["[]", '{"lockfileVersion": 9}']) {
    assert.throws(
      () => updateNpmLockVersion(value, "package-lock.json", "1.2.3", plan),
      /lockfile format 1, 2, or 3/u,
    );
  }
  assert.throws(
    () =>
      updateNpmLockVersion(
        '{"version":"1.2.3","lockfileVersion":1,"packages":{}}',
        "package-lock.json",
        "1.2.3",
        plan,
      ),
    /format 1 must not contain a packages object/u,
  );
  assert.throws(
    () => updateNpmLockVersion(lockV3("1.2.2"), "package-lock.json", "1.2.3", plan),
    /root version must match package.json/u,
  );
  assert.throws(
    () =>
      updateNpmLockVersion(
        '{"version":"1.2.3","lockfileVersion":3}',
        "package-lock.json",
        "1.2.3",
        plan,
      ),
    /missing the packages object/u,
  );
  assert.throws(
    () =>
      updateNpmLockVersion(
        '{"version":"1.2.3","lockfileVersion":3,"packages":[]}',
        "package-lock.json",
        "1.2.3",
        plan,
      ),
    /missing the packages object/u,
  );
  assert.throws(
    () =>
      updateNpmLockVersion(
        '{"version":"1.2.3","lockfileVersion":3,"packages":{"other":{"version":"1.2.3"}}}',
        "package-lock.json",
        "1.2.3",
        plan,
      ),
    /root version must match package.json/u,
  );
  assert.throws(
    () => updateNpmLockVersion(lockV3("1.2.3", "1.2.2"), "package-lock.json", "1.2.3", plan),
    /root version must match package.json/u,
  );
  const missingPackageVersion = JSON.stringify({
    name: "widget",
    version: "1.2.3",
    lockfileVersion: 3,
    packages: { "": { name: "widget" } },
  });
  assert.throws(
    () => updateNpmLockVersion(missingPackageVersion, "package-lock.json", "1.2.3", plan),
    /root version must match package.json/u,
  );
  assert.throws(
    () =>
      updateNpmLockVersion(
        '{"version":"1.2.3","version":"1.2.3","lockfileVersion":1}',
        "package-lock.json",
        "1.2.3",
        plan,
      ),
    /exactly one version property/u,
  );
});
