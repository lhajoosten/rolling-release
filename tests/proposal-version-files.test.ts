import assert from "node:assert/strict";
import { test } from "node:test";

import { planVersionUpdates } from "../src/domain/proposal/version-files.ts";
import type { VersionFileInput } from "../src/domain/proposal/version-files.ts";

function fixture(
  files: readonly (readonly [string, string])[],
  overrides: Partial<VersionFileInput> = {},
): VersionFileInput {
  const contents = new Map(files);
  return {
    directories: {},
    currentVersion: "1.2.0",
    nextVersion: "1.3.0",
    read: (path) => contents.get(path) ?? null,
    paths: [...contents.keys()].toSorted(),
    ...overrides,
  };
}

void test("[RR-009] Given a single npm package, When planned, Then the version tokens change and every other byte is preserved", () => {
  const manifest = `{
  "name": "widget",
  "version": "1.2.0",
  "scripts": {
    "test": "node --test"
  }
}
`;
  const lock = `{
  "name": "widget",
  "version": "1.2.0",
  "lockfileVersion": 3,
  "requires": true,
  "packages": {
    "": {
      "name": "widget",
      "version": "1.2.0"
    }
  }
}
`;
  const result = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["package-lock.json", lock],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: "", python: null, cargo: null });
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["package-lock.json", "package.json"],
  );
  assert.equal(
    result.files.find((file) => file.path === "package.json")?.content,
    manifest.replace('"version": "1.2.0"', '"version": "1.3.0"'),
  );
  assert.equal(
    result.files.find((file) => file.path === "package-lock.json")?.content,
    lock.replaceAll('"version": "1.2.0"', '"version": "1.3.0"'),
  );
});

void test("[RR-009] Given npm shrinkwrap instead of package-lock, When planned, Then the shrinkwrap root entries update", () => {
  const manifest = '{"name":"widget","version":"1.2.0"}\n';
  const lock =
    '{"name":"widget","version":"1.2.0","lockfileVersion":3,"packages":{"":{"name":"widget","version":"1.2.0"}}}\n';
  const result = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["npm-shrinkwrap.json", lock],
    ]),
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.files.map((file) => file.path),
    ["npm-shrinkwrap.json", "package.json"],
  );
  assert.equal(
    result.files.find((file) => file.path === "npm-shrinkwrap.json")?.content,
    lock.replaceAll("1.2.0", "1.3.0"),
  );
});

void test("[RR-009] Given a stale lockfile version, When planned, Then the scope is rejected as divergent", () => {
  const manifest = '{"name":"widget","version":"1.2.0"}\n';
  const lock =
    '{"name":"widget","version":"1.1.0","lockfileVersion":3,"packages":{"":{"name":"widget","version":"1.1.0"}}}\n';
  const result = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["package-lock.json", lock],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "version-divergent");
  assert.equal(result.failure.path, "package-lock.json");
});

void test("[RR-009] Given both npm lockfiles or a lock without a manifest, When planned, Then the layout is rejected", () => {
  const manifest = '{"name":"widget","version":"1.2.0"}\n';
  const lock = '{"name":"widget","version":"1.2.0","lockfileVersion":3,"packages":{}}\n';

  const both = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["package-lock.json", lock],
      ["npm-shrinkwrap.json", lock],
    ]),
  );
  assert.equal(both.ok, false);
  if (both.ok) return;
  assert.equal(both.failure.kind, "layout-unsupported");

  const orphan = planVersionUpdates(fixture([["package-lock.json", lock]]));
  assert.equal(orphan.ok, false);
  if (orphan.ok) return;
  assert.equal(orphan.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given a binary Bun lock, When planned, Then the scope is rejected as unsupported", () => {
  const result = planVersionUpdates(fixture([["bun.lockb", "binary"]]));

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given a text Bun lock, When planned, Then workspace entries update and comments survive", () => {
  const manifest =
    '{\n  "name": "widget",\n  "version": "1.2.0",\n  "workspaces": ["packages/*"]\n}\n';
  const bunLock = `{
  "//": "bun lockfile",
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "widget",
      "version": "1.2.0",
      "dependencies": {
        "foo": "workspace:^"
      }
    },
    "packages/foo": {
      "name": "foo",
      "version": "1.2.0",
      "dependencies": {}
    }
  }
}
`;
  const foo = '{\n  "name": "foo",\n  "version": "1.2.0"\n}\n';
  const result = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["bun.lock", bunLock],
      ["packages/foo/package.json", foo],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const updatedBun = result.files.find((file) => file.path === "bun.lock");
  assert.ok(updatedBun);
  assert.equal(updatedBun.content, bunLock.replaceAll('"1.2.0"', '"1.3.0"'));
  assert.ok(updatedBun.content.includes('"//": "bun lockfile"'));
});

void test("[RR-009] Given an npm workspace, When planned, Then members and local dependency ranges update while unrelated bytes survive", () => {
  const root = `{
  "name": "widget",
  "version": "1.2.0",
  "workspaces": [
    "packages/*"
  ],
  "dependencies": {
    "external": "^2.0.0"
  }
}
`;
  const foo = `{
  "name": "foo",
  "version": "1.2.0",
  "dependencies": {
    "bar": "1.2.0",
    "external": "^2.0.0"
  },
  "peerDependencies": {
    "baz": "workspace:*"
  }
}
`;
  const bar = `{
  "name": "bar",
  "version": "1.2.0",
  "devDependencies": {
    "foo": "^1.2.0"
  },
  "optionalDependencies": {
    "missing-member": "^1.0.0"
  }
}
`;
  const result = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["packages/foo/package.json", foo],
      ["packages/bar/package.json", bar],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const byPath = new Map(result.files.map((file) => [file.path, file.content]));
  assert.deepEqual(
    [...byPath.keys()],
    ["package.json", "packages/bar/package.json", "packages/foo/package.json"],
  );
  assert.equal(
    byPath.get("package.json"),
    root.replace('"version": "1.2.0"', '"version": "1.3.0"'),
  );
  assert.equal(
    byPath.get("packages/foo/package.json"),
    foo
      .replace('"version": "1.2.0"', '"version": "1.3.0"')
      .replace('"bar": "1.2.0"', '"bar": "1.3.0"'),
  );
  assert.equal(
    byPath.get("packages/bar/package.json"),
    bar
      .replace('"version": "1.2.0"', '"version": "1.3.0"')
      .replace('"foo": "^1.2.0"', '"foo": "^1.3.0"'),
  );
});

void test("[RR-009] Given an npm workspace lockfile, When planned, Then nested entries and legacy mirrors update byte-exactly", () => {
  const root = '{\n  "name": "widget",\n  "version": "1.2.0",\n  "workspaces": ["packages/*"]\n}\n';
  const foo = '{\n  "name": "foo",\n  "version": "1.2.0"\n}\n';
  const bar =
    '{\n  "name": "bar",\n  "version": "1.2.0",\n  "dependencies": {\n    "foo": "1.2.0"\n  }\n}\n';
  const lock = `{
  "name": "widget",
  "version": "1.2.0",
  "lockfileVersion": 2,
  "packages": {
    "": {
      "name": "widget",
      "version": "1.2.0"
    },
    "node_modules/bar": {
      "resolved": "packages/bar",
      "link": true
    },
    "packages/foo": {
      "name": "foo",
      "version": "1.2.0"
    },
    "packages/bar": {
      "name": "bar",
      "version": "1.2.0",
      "dependencies": {
        "foo": "1.2.0"
      }
    }
  },
  "dependencies": {
    "bar": {
      "version": "file:packages/bar",
      "requires": {
        "foo": "1.2.0"
      }
    }
  }
}
`;
  const result = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["package-lock.json", lock],
      ["packages/foo/package.json", foo],
      ["packages/bar/package.json", bar],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(
    result.files.find((file) => file.path === "package-lock.json")?.content,
    lock.replaceAll("1.2.0", "1.3.0"),
  );
});

void test("[RR-009] Given a pnpm workspace lock, When planned, Then specifiers update in place preserving quoting and layout", () => {
  const root =
    '{\n  "name": "widget",\n  "version": "1.2.0",\n  "dependencies": {\n    "foo": "1.2.0"\n  }\n}\n';
  const foo = '{\n  "name": "foo",\n  "version": "1.2.0"\n}\n';
  const workspace = "packages:\n  - 'packages/*'\n";
  const lock = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      foo:
        specifier: 1.2.0
        version: link:packages/foo

  packages/foo: {}
`;
  const result = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["pnpm-workspace.yaml", workspace],
      ["pnpm-lock.yaml", lock],
      ["packages/foo/package.json", foo],
    ]),
  );

  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(
    result.files.find((file) => file.path === "pnpm-lock.yaml")?.content,
    lock.replace("specifier: 1.2.0", "specifier: 1.3.0"),
  );
});

void test("[RR-009] Given divergent member versions or unsafe patterns, When planned, Then the scope is rejected", () => {
  const root = '{\n  "name": "widget",\n  "version": "1.2.0",\n  "workspaces": ["packages/*"]\n}\n';
  const foo = '{\n  "name": "foo",\n  "version": "1.2.0"\n}\n';

  const divergent = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["packages/foo/package.json", '{\n  "name": "foo",\n  "version": "1.1.0"\n}\n'],
    ]),
  );
  assert.equal(divergent.ok, false);
  if (divergent.ok) return;
  assert.equal(divergent.failure.kind, "version-divergent");
  assert.equal(divergent.failure.path, "packages/foo/package.json");

  for (const pattern of ["../outside", "/absolute", "!ignored", "packages/**"]) {
    const unsafe = planVersionUpdates(
      fixture([
        ["package.json", `{"name":"widget","version":"1.2.0","workspaces":["${pattern}"]}`],
        ["packages/foo/package.json", foo],
      ]),
    );
    assert.equal(unsafe.ok, false, pattern);
    if (unsafe.ok) return;
    assert.equal(unsafe.failure.kind, "layout-unsupported", pattern);
  }

  const noMatch = planVersionUpdates(
    fixture([["package.json", '{"name":"widget","version":"1.2.0","workspaces":["empty/*"]}']]),
  );
  assert.equal(noMatch.ok, false);
  if (noMatch.ok) return;
  assert.equal(noMatch.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given a local dependency whose range does not match the member, When planned, Then the scope is rejected", () => {
  const root = '{\n  "name": "widget",\n  "version": "1.2.0",\n  "workspaces": ["packages/*"]\n}\n';
  const foo = '{\n  "name": "foo",\n  "version": "1.2.0"\n}\n';
  const bar =
    '{\n  "name": "bar",\n  "version": "1.2.0",\n  "dependencies": {\n    "foo": "2.0.0"\n  }\n}\n';
  const result = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["packages/foo/package.json", foo],
      ["packages/bar/package.json", bar],
    ]),
  );

  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.failure.kind, "layout-unsupported");
});

void test("[RR-009] Given pnpm lockfiles without a usable workspace, When planned, Then the scope is rejected", () => {
  const lock = "lockfileVersion: '9.0'\nimporters:\n  .: {}\n";
  const manifest = '{"name":"widget","version":"1.2.0"}\n';

  const orphan = planVersionUpdates(fixture([["pnpm-lock.yaml", lock]]));
  assert.equal(orphan.ok, false);
  if (orphan.ok) return;
  assert.equal(orphan.failure.kind, "layout-unsupported");
  assert.equal(orphan.failure.path, "package.json");

  const withoutWorkspace = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["pnpm-lock.yaml", lock],
    ]),
  );
  assert.equal(withoutWorkspace.ok, false);
  if (withoutWorkspace.ok) return;
  assert.equal(withoutWorkspace.failure.kind, "layout-unsupported");
  assert.equal(withoutWorkspace.failure.path, "pnpm-lock.yaml");

  const withoutPatterns = planVersionUpdates(
    fixture([
      ["package.json", manifest],
      ["pnpm-workspace.yaml", "other: []\n"],
    ]),
  );
  assert.equal(withoutPatterns.ok, false);
  if (withoutPatterns.ok) return;
  assert.equal(withoutPatterns.failure.kind, "layout-unsupported");
  assert.equal(withoutPatterns.failure.path, "pnpm-workspace.yaml");
});

void test("[RR-009] Given no Node manifests, When planned, Then the Node scope is absent without failure", () => {
  const result = planVersionUpdates(fixture([["README.md", "# widget\n"]]));

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.scope, { node: null, python: null, cargo: null });
  assert.deepEqual(result.files, []);
});

void test("[RR-009] Given bootstrap versions, When planned, Then only matching bootstrap manifests are accepted", () => {
  const bootstrapped = planVersionUpdates(
    fixture([["package.json", '{"name":"widget","version":"0.1.0"}\n']], {
      currentVersion: null,
    }),
  );
  assert.equal(bootstrapped.ok, true);
  if (bootstrapped.ok)
    assert.equal(bootstrapped.files[0]?.content, '{"name":"widget","version":"1.3.0"}\n');

  const wrongBootstrap = planVersionUpdates(
    fixture([["package.json", '{"name":"widget","version":"1.2.0"}\n']], {
      currentVersion: null,
    }),
  );
  assert.equal(wrongBootstrap.ok, false);
  if (wrongBootstrap.ok) return;
  assert.equal(wrongBootstrap.failure.kind, "version-divergent");
});

void test("[RR-009] Given identical inputs in different orders, When planned repeatedly, Then the output is byte-identical", () => {
  const root = '{\n  "name": "widget",\n  "version": "1.2.0",\n  "workspaces": ["packages/*"]\n}\n';
  const foo = '{\n  "name": "foo",\n  "version": "1.2.0"\n}\n';
  const first = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["packages/foo/package.json", foo],
    ]),
  );
  const second = planVersionUpdates(
    fixture(
      [
        ["packages/foo/package.json", foo],
        ["package.json", root],
      ],
      { paths: ["packages/foo/package.json", "package.json"] },
    ),
  );
  const third = planVersionUpdates(
    fixture([
      ["package.json", root],
      ["packages/foo/package.json", foo],
    ]),
  );

  assert.deepEqual(first, second);
  assert.deepEqual(first, third);
});
