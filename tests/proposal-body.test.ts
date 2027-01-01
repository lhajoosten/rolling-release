import assert from "node:assert/strict";
import test from "node:test";
import { insertChangelogSection } from "../src/domain/release-plan/changelog.ts";
import { renderProposalBody } from "../src/domain/proposal/body.ts";
import { renderReleaseNotes } from "../src/domain/release-plan/planner.ts";
import type { ReleasePlanChange, ReleasePlanProvider } from "../src/domain/release-plan/model.ts";

const head = "c".repeat(40);
const baseline = {
  kind: "stable-tag",
  reference: "v1.2.3",
  version: "1.2.3",
  commitSha: "b".repeat(40),
} as const;
const comparisons = {
  source: "https://source.tanstack.com/@org/repo/compare/v1.2.3...v1.3.0",
  github: "https://github.com/org/repo/compare/v1.2.3...v1.3.0",
  ado: "https://dev.azure.com/org/project/_git/repo/branchCompare?baseVersion=GTv1.2.3&targetVersion=GTv1.3.0&_a=files",
};
const range = (provider: ReleasePlanProvider) => "[v1.2.3...v1.3.0](" + comparisons[provider] + ")";
function change(
  pullRequest: number,
  text: string,
  extras: Partial<ReleasePlanChange> = {},
): ReleasePlanChange {
  return {
    pullRequest,
    commitSha: "a".repeat(40),
    section: "features",
    subject: "feat(api): " + text,
    author: "pat",
    breaking: false,
    bump: 2,
    ...extras,
  };
}
function fixture(
  changes: ReleasePlanChange[],
  provider: ReleasePlanProvider = "source",
  action = false,
) {
  const input = {
    repository: provider === "ado" ? "org/project/repo" : "org/repo",
    provider,
    date: "2026-12-31",
    version: "1.3.0",
    changes,
  };
  const requiredActions = action
    ? [
        { pullRequest: 1, action: "check API" },
        { pullRequest: 2, action: "migrate now" },
      ]
    : [];
  const pulls = requiredActions.map((row) => ({
    number: row.pullRequest,
    requiredAction: row.action,
  }));
  const plan = { ...input, baseline, notes: renderReleaseNotes({ ...input, requiredActions }) };
  return { body: renderProposalBody(plan, pulls, head), plan, pulls };
}

void test("show the release heading once, then summary, changes and a final comparison", () => {
  const { plan, pulls, body } = fixture([change(1, "héllo 🧪")]);
  const expected = [
    "# Release: v1.3.0 - (2026-12-31)",
    "### Summary",
    "This release includes 1 feature.",
    "---",
    "### What changed:",
    "#### Features",
    "- feat(api): héllo 🧪 ([#1](https://source.tanstack.com/@org/repo/pull/1), by [@pat](https://source.tanstack.com/@pat))",
  ].join("\n\n");
  assert.equal(body, expected + "\n\n---\n\n" + range("source"));
  assert.ok(plan.notes.startsWith("## Release: v1.3.0 - (2026-12-31)\n\n---\n\n### Summary"));
  assert.equal(
    renderProposalBody(
      { ...plan, baseline: { ...baseline, kind: "start-sha", version: null } },
      pulls,
      head,
    ),
    expected,
  );
});

void test("exactly 4000 UTF-16 units fit, one more unit omits even a single oversized merge", () => {
  const sized = (n: number) => fixture([change(1, "🎯" + "x".repeat(n))], "ado");
  const need = 4000 - sized(0).body.length;
  const exact = sized(need);
  assert.equal(exact.body.length, 4000);
  assert.ok(exact.body.endsWith("\n\n---\n\n" + range("ado")) && exact.body.includes("🎯"));
  const over = fixture(
    exact.plan.changes.map((c) => ({ ...c, author: c.author + "x" })),
    "ado",
  );
  assert.ok(over.body.length <= 4000);
  assert.ok(over.body.includes("... en nog 1 PR-merge "));
  assert.ok(!over.body.includes("🎯"));
  assert.ok(over.body.startsWith("# Release: v1.3.0 - (2026-12-31)\n\n... en nog"));
});

void test("repeated PRs across headings and actions stay indivisible; omitted count is unique", () => {
  const first = [change(1, "ship 🧪 [safe]"), change(1, "break", { breaking: true })];
  const more = [
    change(2, "omitted"),
    change(2, "z".repeat(4000), { section: "maintenance" }),
    change(3, "later"),
  ];
  const { body } = fixture([...first, ...more], "github", true);
  assert.ok(
    body.includes("#### Features") &&
      body.includes("**Breaking changes**") &&
      body.includes("### Required actions\n\n- check API"),
  );
  assert.equal(body.match(/\[#1\]/gu)?.length, 3);
  assert.doesNotMatch(body, /omitted|later|migrate now|### Maintenance|\[#2\]/u);
  assert.equal(body.split("... en nog ").length, 2);
  assert.ok(
    body.endsWith(
      "... en nog 2 PR-merges die wegens truncatie niet konden worden weergegeven, zie [CHANGELOG.md](https://github.com/org/repo/blob/" +
        head +
        "/CHANGELOG.md).\n\n---\n\n" +
        range("github"),
    ),
  );
  assert.ok(body.isWellFormed());
});

void test("reserve footer space before admitting the last otherwise fitting entry", () => {
  const fixed = fixture([change(1, "keep"), change(2, "x")]).body.length;
  const rows = [change(1, "keep"), change(2, "x".repeat(1 + 3999 - fixed))];
  const full = fixture(rows);
  assert.ok(full.body.length >= 3999);
  assert.ok(full.body.endsWith(range("source")) && !full.body.includes("truncatie"));
  const { body } = fixture([...rows, change(3, "y".repeat(1000))]);
  assert.ok(body.includes("keep") && body.includes("nog 2 PR-merges"));
  assert.ok(body.length <= 4000 && !body.includes("xxx"));
});

void test("truncated links bind native changelog URLs to the proposal commit, including SHA-256", () => {
  for (const [provider, url] of [
    ["source", "https://source.tanstack.com/@org/repo/blob/" + head + "/CHANGELOG.md"],
    ["github", "https://github.com/org/repo/blob/" + head + "/CHANGELOG.md"],
    ["ado", "https://dev.azure.com/org/project/_git/repo?path=%2FCHANGELOG.md&version=GC" + head],
  ] as const) {
    const { plan, pulls, body } = fixture([change(8, "🧪".repeat(2100))], provider);
    assert.ok(body.endsWith("(" + url + ").\n\n---\n\n" + range(provider)));
    assert.ok(
      renderProposalBody(plan, pulls, "d".repeat(64)).includes(url.replace(head, "d".repeat(64))),
    );
  }
});

void test("never publish a fabricated omission count or an oversized footer", () => {
  const { plan, pulls } = fixture([change(1, "x".repeat(4000))]);
  assert.throws(
    () => renderProposalBody({ ...plan, changes: [] }, pulls, head),
    /bounded changelog/u,
  );
  assert.throws(
    () => renderProposalBody({ ...plan, repository: "a/".repeat(2300) }, pulls, head),
    /bounded changelog/u,
  );
});

void test("all native compare links are last, even with full release text", () => {
  for (const provider of ["source", "github", "ado"] as const) {
    const { body } = fixture([change(1, "complete")], provider);
    assert.ok(body.endsWith("\n\n---\n\n" + range(provider)));
    assert.equal(body.split("](" + comparisons[provider] + ")").length, 2);
  }
});

void test("frozen highlights stay concise under truncation and never detach required actions", () => {
  const { plan, pulls } = fixture(
    [change(1, "keep"), change(2, "x".repeat(4000)), change(3, "later")],
    "ado",
    true,
  );
  const summary = "Highlights include “keep” and “later”.";
  const body = renderProposalBody(plan, pulls, head, summary);
  assert.ok(body.length <= 4000);
  assert.ok(body.includes(summary) && body.includes("... en nog 2 PR-merges"));
  assert.ok(body.includes("- check API") && !body.includes("migrate now"));
  assert.ok(body.endsWith(range("ado")));
  assert.equal(renderProposalBody(plan, pulls, head, summary), body);
});

void test("changelog notes close with the previous and current native tag comparison", () => {
  for (const provider of ["source", "github", "ado"] as const) {
    const { plan, body } = fixture([change(1, "export rows")], provider, true);
    const notes = renderReleaseNotes({
      ...plan,
      previousVersion: baseline.version,
      requiredActions: [{ pullRequest: 1, action: "check API" }],
    });
    assert.ok(notes.endsWith("**Full changelog**: " + range(provider) + "\n"));
    assert.match(notes, /### Required actions[\s\S]+check API[\s\S]+\*\*Full changelog\*\*/u);
    assert.ok(body.endsWith(range(provider)));
    assert.doesNotMatch(body, /Full changelog/u);
  }
});

void test("insert before a real release heading while keeping the title, preamble, and older section", () => {
  const section = "## Release: v1.3.0 - (2026-12-31)\n\nNew notes.\n";
  const preamble = "# Changelog\n\nExample format:\n\n```markdown\n## v8.7.6\n````\n\n";
  const older = "## Release: v1.2.3 - (2026-12-30)\n\nExisting notes.\n";
  assert.equal(
    insertChangelogSection(preamble + older, section),
    preamble + section + "\n" + older,
  );
  assert.equal(insertChangelogSection("# Changelog", section), "# Changelog\n\n" + section);
  assert.equal(insertChangelogSection(null, section), "# Changelog\n\n" + section);
});
