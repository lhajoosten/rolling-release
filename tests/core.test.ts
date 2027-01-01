import assert from "node:assert/strict";
import { test } from "node:test";
import { planRelease, pullRequestImpact, renderRelease } from "../src/domain/release/core.ts";

const changes = [
  { number: 41, title: "feat(export): add CSV export", author: "alice", requiredAction: null },
  { number: 42, title: "feat(export): add column selection", author: "bob", requiredAction: null },
  {
    number: 43,
    title: "fix: retain export settings",
    author: "carol",
    requiredAction: "Restart the export worker.",
  },
];
const input = { repository: "acme/widget", previousVersion: "1.2.3", changes };

void test("golden release is deterministic and includes credits and tag comparison", () => {
  const result = planRelease({ ...input, changes: changes.toReversed() });
  assert.deepEqual(result, {
    kind: "release",
    version: "1.3.0",
    markdown: `## v1.3.0\n\n### ✨ Features\n\n- add CSV export ([#41](https://github.com/acme/widget/pull/41)) by [@alice](https://github.com/alice)\n- add column selection ([#42](https://github.com/acme/widget/pull/42)) by [@bob](https://github.com/bob)\n\n### 🐛 Fixes\n\n- retain export settings ([#43](https://github.com/acme/widget/pull/43)) by [@carol](https://github.com/carol)\n\n### 🛠️ Required actions\n\n- Restart the export worker. ([#43](https://github.com/acme/widget/pull/43))\n\n[Full changelog v1.2.3...v1.3.0](https://github.com/acme/widget/compare/v1.2.3...v1.3.0)\n`,
  });
});

void test("maintenance waits and breaking versions follow stable and pre-1.0 rules", () => {
  const only = [{ ...changes[0]!, title: "docs: explain exports" }];
  assert.deepEqual(planRelease({ ...input, changes: only }), { kind: "pending" });
  const breaking = [{ ...only[0]!, title: "docs!: remove exports" }];
  assert.equal(planRelease({ ...input, changes: breaking }).kind, "release");
  const prerelease = planRelease({ ...input, previousVersion: "0.4.7", changes: breaking });
  assert.equal(prerelease.kind === "release" && prerelease.version, "0.5.0");
});

void test("rejects invalid identities and escapes untrusted content", () => {
  assert.throws(() => planRelease({ ...input, repository: "../evil" }));
  assert.throws(() => planRelease({ ...input, changes: [changes[0]!, changes[0]!] }));
  const output = renderRelease({
    ...input,
    version: "1.3.0",
    changes: [{ ...changes[0]!, title: "feat: <script> [link](x)", requiredAction: "<img>" }],
  });
  assert.ok(!output.includes("<script>"));
  assert.ok(!output.includes("[link](x)"));
  assert.ok(output.includes("&#60;img&#62;"));
});

void test("credits a captured GitHub App bot without injecting Markdown", () => {
  const output = renderRelease({
    ...input,
    version: "1.3.0",
    changes: [{ ...changes[0]!, author: "dependabot[bot]" }],
  });
  assert.ok(output.includes("[@dependabot&#91;bot&#93;](https://github.com/dependabot%5Bbot%5D)"));
});

void test("accepts a Source app author without treating it as a GitHub bot", () => {
  const result = planRelease({
    ...input,
    provider: "source",
    changes: [
      {
        number: 45,
        title: "fix(source): recover a lost draft",
        author: "rolling-release[app]",
        requiredAction: null,
      },
    ],
  });
  assert.equal(result.kind, "release");
  assert.ok(result.markdown.includes("recover a lost draft"));
  assert.throws(
    () =>
      planRelease({
        ...input,
        changes: [
          {
            number: 45,
            title: "fix: recover a lost draft",
            author: "rolling-release[app]",
            requiredAction: null,
          },
        ],
      }),
    /Invalid author/u,
  );
});

void test("live titles enforce scope, subject and control-character boundaries", () => {
  assert.equal(pullRequestImpact("feat(export): add CSV"), "minor");
  assert.equal(pullRequestImpact("fix(export): retain settings"), "patch");
  assert.equal(pullRequestImpact("chore(deps): bump"), "maintenance (no bump)");
  assert.equal(pullRequestImpact("feat(export)!: break"), "major (minor before 1.0)");
  for (const title of [
    "add CSV export",
    "feat(Export): add CSV",
    "feat(export):  add CSV",
    "feat(export): add CSV ",
    "feat(export): ...",
    "feat(export): add\u0007CSV",
  ])
    assert.equal(pullRequestImpact(title), null, title);
});

void test("rejects malformed historical input before rendering", () => {
  assert.throws(() => planRelease({ ...input, previousVersion: "1.2" }), /Invalid stable version/u);
  assert.throws(
    () =>
      planRelease({
        ...input,
        changes: [
          {
            ...changes[0]!,
            requiredAction: "   ",
          },
        ],
      }),
    /Invalid required action/u,
  );
  assert.throws(
    () => planRelease({ ...input, changes: [{ ...changes[0]!, title: "add CSV export" }] }),
    /Invalid conventional title/u,
  );
});

void test("Given Source rendering, When notes are rendered, Then provider links and app credits stay native", () => {
  const output = renderRelease({
    repository: "acme/widget",
    previousVersion: "1.2.3",
    provider: "source",
    version: "1.3.0",
    changes: [
      {
        number: 46,
        title: "feat(source): refresh drafts",
        author: "rolling-release[app]",
        requiredAction: null,
      },
    ],
  });
  assert.match(output, /https:\/\/source\.tanstack\.com\/@acme\/widget\/pull\/46/u);
  assert.match(output, /https:\/\/source\.tanstack\.com\/apps\/rolling-release/u);
  assert.doesNotMatch(output, /Full changelog/u);
});

void test("M7 legacy renderer accepts an explicit GitHub provider", () => {
  const output = renderRelease({ ...input, provider: "github", version: "1.3.0" });
  assert.match(output, /https:\/\/github\.com\/acme\/widget\/pull\/41/u);
  assert.doesNotMatch(output, /source\.tanstack\.com/u);
});

void test("targetMajor requests one major without manufacturing a breaking change", () => {
  const request = {
    ...input,
    changes: [
      {
        number: 44,
        title: "chore(release): declare stability",
        author: null,
        requiredAction: null,
      },
    ],
    previousVersion: "0.13.0",
    targetMajor: 1,
  };
  const first = planRelease(request);
  assert.equal(first.kind, "release");
  assert.equal(first.version, "1.0.0");
  assert.match(first.markdown, /declare stability/u);
  assert.doesNotMatch(first.markdown, /Breaking/u);
  assert.deepEqual(planRelease({ ...request, changes: [] }), { kind: "pending" });
  assert.deepEqual(planRelease({ ...request, previousVersion: "1.0.0" }), { kind: "pending" });
  assert.deepEqual(planRelease({ ...input, targetMajor: 1 }), planRelease(input));
  const later = { ...input, previousVersion: "2.0.1" };
  assert.deepEqual(planRelease({ ...later, targetMajor: 1 }), planRelease(later));
  const next = planRelease({ ...input, targetMajor: 2 });
  assert.equal(next.kind, "release");
  assert.equal(next.version, "2.0.0");
  const initial = planRelease({ ...request, previousVersion: null });
  assert.equal(initial.kind, "release");
  assert.equal(initial.version, "1.0.0");
});

void test("targetMajor rejects invalid values and skipped majors", () => {
  for (const targetMajor of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, 3])
    assert.throws(() => planRelease({ ...input, targetMajor }), /targetMajor/u);
  assert.throws(
    () => planRelease({ ...input, previousVersion: null, targetMajor: 2 }),
    /targetMajor/u,
  );
});
