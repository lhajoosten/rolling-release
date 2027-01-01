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
  assert.ok(plan.notes.startsWith("## Release: v1.3.0 - (2026-12-31)\n\n### Summary"));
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
  assert.equal(sized(need - 1).body.length, 3999);
  assert.doesNotMatch(sized(need - 1).body, /en nog/u);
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
  assert.ok(over.body.includes("### Summary\n\nThis release includes 1 feature."));
  assert.doesNotMatch(over.body, /What changed|#### Features/u);
});

void test("complete bullets from a partially visible PR keep its action and count once", () => {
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
  assert.match(body, /omitted[\s\S]+later[\s\S]+Breaking changes[\s\S]+migrate now/u);
  assert.doesNotMatch(body, /zzz|### Maintenance/u);
  assert.equal(body.split("... en nog ").length, 2);
  assert.ok(
    body.endsWith(
      "... en nog 1 PR-merge die niet volledig wordt getoond, zie [CHANGELOG.md](https://github.com/org/repo/blob/" +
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
  assert.ok(body.includes("keep") && body.includes("yyy") && body.includes("nog 1 PR-merge "));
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
  assert.ok(body.includes(summary) && body.includes("... en nog 1 PR-merge "));
  assert.ok(
    body.includes("feat(api): later") &&
      body.includes("- check API") &&
      !body.includes("migrate now"),
  );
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

void test("the three providers fit individual lines from one large PR in canonical order", () => {
  for (const provider of ["source", "github", "ado"] as const) {
    const features = Array.from({ length: 60 }, (_, i) =>
      change(306, "entry " + String(i) + " 🎯"),
    );
    const rows = [
      change(280, "older docs", { section: "documentation" }),
      ...features,
      change(307, "z".repeat(4100)),
      change(307, "x".repeat(4200)),
    ];
    const { body, plan } = fixture(rows, provider);
    assert.ok(body.length <= 4000 && body.isWellFormed());
    assert.ok(body.includes("entry 0 🎯") && body.includes("entry 12 🎯"));
    assert.doesNotMatch(body, /entry 59|zzz|xxx/u);
    assert.match(body, /nog 3 PR-merges die niet volledig worden getoond/u);
    assert.ok(body.endsWith(range(provider)));
    for (const line of body.split("\n").filter((l) => l.startsWith("- ")))
      assert.ok(plan.notes.split("\n").includes(line));
    assert.ok(plan.notes.includes("entry 59 🎯"));
  }
});

void test("all providers keep a complete 3999 or 4000 unit body and bound 4001", () => {
  for (const provider of ["source", "github", "ado"] as const) {
    const sized = (n: number) => fixture([change(306, "🎯" + "x".repeat(n))], provider).body;
    const offset = sized(0).length;
    for (const n of [3999, 4000]) {
      const body = sized(n - offset);
      assert.equal(body.length, n);
      assert.ok(body.includes("🎯") && !body.includes("... en nog"));
    }
    const body = sized(4001 - offset);
    assert.ok(body.length <= 4000 && body.endsWith(range(provider)));
    assert.ok(!body.includes("🎯") && body.includes("1 PR-merge die niet volledig wordt getoond"));
  }
});

void test("one large PR contributes as many complete bullets as fit and counts once", () => {
  const rows = Array.from({ length: 80 }, (_, i) =>
    change(306, "row " + String(i).padStart(2, "0")),
  );
  const { body } = fixture(rows);
  const visible = body.split("\n").filter((line) => line.startsWith("- "));
  assert.ok(visible.length > 1 && visible.length < rows.length);
  assert.ok(body.length + visible[0]!.length + 1 > 4000);
  assert.match(body, /nog 1 PR-merge die niet volledig wordt getoond/u);
  assert.ok(body.endsWith(range("source")));
});
