import assert from "node:assert/strict";
import { test } from "node:test";

import { updateUvLockVersion } from "../src/domain/versions/uv-version.ts";
import { VersionFilesError } from "../src/domain/versions/version-adapters.ts";

const manifest = '[project]\nname = "widget"\nversion = "1.2.0"\n';
const plan = { currentVersion: "1.2.0", nextVersion: "1.3.0" };
const rootLock = (version: string, source = 'source = { editable = "." }') =>
  `version = 1

[[package]]
name = "widget"
version = "${version}"
${source}
`;

void test("uv.lock updates the matching root entry and preserves every other byte", () => {
  const lock = rootLock("1.2.0");
  const result = updateUvLockVersion(manifest, lock, { version: "1.2.0", content: manifest }, plan);

  assert.equal(result, lock.replace('version = "1.2.0"', 'version = "1.3.0"'));
});

void test("uv.lock keeps the original quoting of the root version", () => {
  const lock = `version = 1

[[package]]
name = "widget"
version = '1.2.0'
source = { virtual = "." }
`;
  const result = updateUvLockVersion(manifest, lock, { version: "1.2.0", content: manifest }, plan);

  assert.equal(result, lock.replace("version = '1.2.0'", "version = '1.3.0'"));
});

void test("uv.lock rejects a root version that disagrees with pyproject.toml", () => {
  const lock = rootLock("1.1.0");

  assert.throws(
    () => updateUvLockVersion(manifest, lock, { version: "1.2.0", content: manifest }, plan),
    /root version disagrees with pyproject\.toml/u,
  );
});

void test("uv.lock requires exactly one matching root entry", () => {
  const none = `version = 1

[[package]]
name = "other"
version = "1.2.0"
source = { registry = "https://example.invalid" }
`;
  assert.throws(
    () => updateUvLockVersion(manifest, none, { version: "1.2.0", content: manifest }, plan),
    /exactly one matching root project entry/u,
  );

  const duplicate = `${rootLock("1.2.0", 'source = { virtual = "." }')}\n[[package]]\nname = "widget"\nversion = "1.2.0"\nsource = { editable = "." }\n`;
  assert.throws(
    () => updateUvLockVersion(manifest, duplicate, { version: "1.2.0", content: manifest }, plan),
    /exactly one matching root project entry/u,
  );
});

void test("uv.lock rejects malformed package entries and unsupported formats", () => {
  const noSource = `version = 1

[[package]]
name = "widget"
version = "1.2.0"
`;
  assert.throws(
    () => updateUvLockVersion(manifest, noSource, { version: "1.2.0", content: manifest }, plan),
    /malformed package entries/u,
  );

  const badName = `version = 1

[[package]]
name = 42
version = "1.2.0"
source = { editable = "." }
`;
  assert.throws(
    () => updateUvLockVersion(manifest, badName, { version: "1.2.0", content: manifest }, plan),
    /malformed package entries/u,
  );

  assert.throws(
    () =>
      updateUvLockVersion(manifest, "version = 2\n", { version: "1.2.0", content: manifest }, plan),
    /Unsupported uv\.lock format/u,
  );

  assert.throws(
    () =>
      updateUvLockVersion(
        manifest,
        "version = 1\nrevision = 7\n",
        { version: "1.2.0", content: manifest },
        plan,
      ),
    /Unsupported uv\.lock format/u,
  );

  assert.throws(
    () =>
      updateUvLockVersion(manifest, "not = [toml\n", { version: "1.2.0", content: manifest }, plan),
    /must be valid TOML/u,
  );
});

void test("uv.lock rejects workspace member documents", () => {
  assert.throws(
    () =>
      updateUvLockVersion(
        manifest,
        'version = 1\nmembers = ["a"]\n\n[[package]]\nname = "widget"\nversion = "1.2.0"\nsource = { editable = "." }\n',
        { version: "1.2.0", content: manifest },
        plan,
      ),
    /workspace members are unsupported/u,
  );

  assert.throws(
    () =>
      updateUvLockVersion(
        manifest,
        'version = 1\n[manifest]\nmembers = ["a"]\n\n[[package]]\nname = "widget"\nversion = "1.2.0"\nsource = { editable = "." }\n',
        { version: "1.2.0", content: manifest },
        plan,
      ),
    /workspace members are unsupported/u,
  );
});

void test("uv.lock rejects local sources outside the matching root entry", () => {
  const localSource = `version = 1

[[package]]
name = "widget"
version = "1.2.0"
source = { editable = "." }

[[package]]
name = "sibling"
version = "1.0.0"
source = { editable = "../sibling" }
`;
  assert.throws(
    () => updateUvLockVersion(manifest, localSource, { version: "1.2.0", content: manifest }, plan),
    /local or unsupported package source/u,
  );

  const fileUrl = `version = 1

[[package]]
name = "widget"
version = "1.2.0"
source = { editable = "." }

[[package]]
name = "sibling"
version = "1.0.0"
source = { url = "file:///tmp/sibling" }
`;
  assert.throws(
    () => updateUvLockVersion(manifest, fileUrl, { version: "1.2.0", content: manifest }, plan),
    /local or unsupported package source/u,
  );
});

void test("uv.lock accepts remote sources for non-root packages", () => {
  const remote = `version = 1

[[package]]
name = "widget"
version = "1.2.0"
source = { editable = "." }

[[package]]
name = "left-pad"
version = "1.0.0"
source = { registry = "https://example.invalid" }
`;
  const result = updateUvLockVersion(
    manifest,
    remote,
    { version: "1.2.0", content: manifest },
    plan,
  );

  assert.equal(result, remote.replace('version = "1.2.0"', 'version = "1.3.0"'));
});

void test("uv.lock release updates require a clean single root project", () => {
  const workspaceManifest =
    '[project]\nname = "widget"\nversion = "1.2.0"\n\n[tool.uv.workspace]\nmembers = ["packages/*"]\n';
  assert.throws(
    () =>
      updateUvLockVersion(
        workspaceManifest,
        rootLock("1.2.0"),
        { version: "1.2.0", content: workspaceManifest },
        plan,
      ),
    /single root project without uv workspaces or local path dependencies/u,
  );

  const pathDependency =
    '[project]\nname = "widget"\nversion = "1.2.0"\ndependencies = ["sibling @ file:///tmp/sibling"]\n';
  assert.throws(
    () =>
      updateUvLockVersion(
        pathDependency,
        rootLock("1.2.0"),
        { version: "1.2.0", content: pathDependency },
        plan,
      ),
    /single root project without uv workspaces or local path dependencies/u,
  );

  const sourcedPath =
    '[project]\nname = "widget"\nversion = "1.2.0"\n\n[tool.uv.sources]\nsibling = [{ path = "../sibling" }]\n';
  assert.throws(
    () =>
      updateUvLockVersion(
        sourcedPath,
        rootLock("1.2.0"),
        { version: "1.2.0", content: sourcedPath },
        plan,
      ),
    /single root project without uv workspaces or local path dependencies/u,
  );

  const invalidName = '[project]\nname = "Widget!"\nversion = "1.2.0"\n';
  assert.throws(
    () =>
      updateUvLockVersion(
        invalidName,
        rootLock("1.2.0"),
        { version: "1.2.0", content: invalidName },
        plan,
      ),
    /static \[project\] name and version/u,
  );
});

void test("uv.lock errors are typed VersionFilesError", () => {
  assert.throws(
    () =>
      updateUvLockVersion(
        manifest,
        rootLock("1.1.0"),
        { version: "1.2.0", content: manifest },
        plan,
      ),
    (error: unknown) => error instanceof VersionFilesError,
  );
});
