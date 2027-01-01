import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseDocument } from "yaml";
import {
  dispatchRunName,
  hasExistingCanaryDispatch,
  currentHeadReviewDecision,
  normalizeNativeSquashMessage,
  requireReviewPolicy,
  resolveCanaryLanding,
  validateCanaryImage,
  type ApiGet,
  type JsonObject,
} from "../scripts/rr-v2-canary-dispatch.ts";

void test("normalizes exact GitHub squash suffix and verified App trailer", () => {
  const title = "chore(release): v0.2.2";
  const trailer =
    "Co-authored-by: rolling-release-log[bot] <356902848+rolling-release-log[bot]@users.noreply.github.com>";
  assert.equal(normalizeNativeSquashMessage(`${title} (#9)\n\n${trailer}`, title, 9), title);
  assert.equal(normalizeNativeSquashMessage(`${title} (#9)\n\n${trailer}\n`, title, 9), title);
});

void test("rejects changed provider suffix, missing or false App trailer, and extra body", () => {
  const title = "chore(release): v0.2.2";
  const trailer =
    "Co-authored-by: rolling-release-log[bot] <356902848+rolling-release-log[bot]@users.noreply.github.com>";
  for (const message of [
    `${title} (#8)\n\n${trailer}`,
    `${title} (#9)`,
    `${title} (#9)\n\nCo-authored-by: Rolling Release <rolling-release@example.invalid>`,
    `${title} (#9)\n\n${trailer}\n\nUnexpected body`,
    `${title} (#9)\n\n${trailer}\n${trailer}`,
  ]) {
    assert.throws(() => normalizeNativeSquashMessage(message, title, 9));
  }
});

const repository = "lhajoosten/rolling-release";
const repositoryId = 1449550207;
const canaryRepository = "lhajoosten/rr-qualification-cae28736";
const canaryRepositoryId = 1520954259;
const sourcePr = 301;
const seedPr = 1;
const candidatePr = 9;
const headSha = "a".repeat(40);
const mergeSha = "b".repeat(40);
const seedHeadSha = "d".repeat(40);
const seedBaseSha = "e".repeat(40);
const seedMergeSha = "9".repeat(40);
const candidateHeadSha = "f".repeat(40);
const image = "docker.io/lhajoosten/rolling-release@sha256:" + "c".repeat(64);
const outputTag = "v0.2.2";
const outputBranch = "rr-probe/v0.2.2-native";
const branchRulesetRevision = "2027-01-01T16:00:00.000Z";
const mainRuleset = {
  id: 31054777,
  source: canaryRepository,
  target: "branch",
  enforcement: "active",
  updated_at: "2027-01-01T21:15:10.418+01:00",
  bypass_actors: [],
  conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "required_linear_history" },
    {
      type: "pull_request",
      parameters: {
        required_approving_review_count: 0,
        required_review_thread_resolution: true,
      },
    },
  ],
};
const branchRuleset = {
  id: 31054779,
  source: canaryRepository,
  target: "branch",
  enforcement: "active",
  updated_at: branchRulesetRevision,
  bypass_actors: [],
  conditions: { ref_name: { include: ["refs/heads/" + outputBranch], exclude: [] } },
  rules: [{ type: "update" }, { type: "deletion" }],
};
const tagRuleset = {
  id: 31054778,
  source: canaryRepository,
  target: "tag",
  enforcement: "active",
  updated_at: "2027-01-01T21:15:11.245+01:00",
  bypass_actors: [],
  conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
  rules: [{ type: "update" }, { type: "deletion" }],
};

function context(): JsonObject {
  return {
    repository,
    repositoryId,
    ref: "refs/heads/main",
    refProtected: "true",
  };
}

function setup(): JsonObject {
  return {
    seedPr,
    seedHeadSha,
    seedBaseSha,
    seedSubject: "fix(fixture): add the next reviewed canary input",
    outputBranch,
    outputTag,
    date: "2027-01-02",
    branchRulesetRevision,
  };
}

function sourcePull(overrides: JsonObject = {}): JsonObject {
  return {
    number: sourcePr,
    state: "closed",
    merged: true,
    merged_at: "2027-01-01T16:00:00Z",
    merge_commit_sha: mergeSha,
    merged_by: { id: 168067651, login: "lhajoosten", type: "User" },
    head: {
      sha: headSha,
      repo: { id: repositoryId, full_name: repository },
    },
    base: {
      ref: "main",
      repo: { id: repositoryId, full_name: repository },
    },
    ...overrides,
  };
}

function seedPull(overrides: JsonObject = {}): JsonObject {
  return {
    number: seedPr,
    state: "closed",
    merged: true,
    merged_at: "2027-01-01T15:00:00Z",
    merge_commit_sha: seedMergeSha,
    title: "fix(fixture): add the next reviewed canary input",
    head: {
      sha: seedHeadSha,
      repo: { id: canaryRepositoryId, full_name: canaryRepository },
    },
    base: {
      ref: "main",
      sha: seedBaseSha,
      repo: { id: canaryRepositoryId, full_name: canaryRepository },
    },
    ...overrides,
  };
}

function candidatePull(overrides: JsonObject = {}): JsonObject {
  return {
    number: candidatePr,
    state: "closed",
    merged: true,
    merged_at: "2027-01-02T16:00:00Z",
    merge_commit_sha: "8".repeat(40),
    title: "chore(release): " + outputTag,
    user: { id: 356902848, login: "rolling-release-log[bot]", type: "Bot" },
    merged_by: { id: 168067651, login: "lhajoosten", type: "User" },
    head: {
      ref: outputBranch,
      sha: candidateHeadSha,
      repo: { id: canaryRepositoryId, full_name: canaryRepository },
    },
    base: {
      ref: "main",
      sha: seedMergeSha,
      repo: { id: canaryRepositoryId, full_name: canaryRepository },
    },
    ...overrides,
  };
}

function review(
  head: string,
  state = "APPROVED",
  submittedAt = "2027-01-01T15:30:00Z",
  overrides: JsonObject = {},
) {
  return {
    user: { id: 168067651, login: "lhajoosten", type: "User" },
    state,
    commit_id: head,
    submitted_at: submittedAt,
    ...overrides,
  };
}

function run(overrides: JsonObject = {}): JsonObject {
  return {
    workflow_id: 433199349,
    name: "Release quality",
    event: "push",
    status: "completed",
    conclusion: "success",
    head_branch: "main",
    head_sha: mergeSha,
    head_repository: { id: repositoryId, full_name: repository },
    ...overrides,
  };
}

function nativeEvent(runValue: JsonObject = run()): JsonObject {
  return { workflow_run: runValue };
}

function fakeSourceApi(overrides: Record<string, unknown> = {}): ApiGet {
  return async (path) => {
    const values: Record<string, unknown> = {
      ["commits/" + mergeSha + "/pulls?per_page=100"]: [{ number: sourcePr }],
      ["pulls/" + sourcePr]: sourcePull(),
      ["rules/branches/main"]: [
        {
          type: "pull_request",
          ruleset_id: 29364551,
          ruleset_source: "lhajoosten/rolling-release",
          parameters: { required_approving_review_count: 0 },
        },
      ],
      ["pulls/" + sourcePr + "/reviews?per_page=100"]: [],
      ...overrides,
    };
    if (!(path in values)) throw new Error("Unexpected source API read: " + path);
    return values[path];
  };
}

function fakeCanaryApi(overrides: Record<string, unknown> = {}): ApiGet {
  return async (path) => {
    const query = new URLSearchParams({
      state: "all",
      head: "lhajoosten:" + outputBranch,
      base: "main",
      per_page: "2",
    });
    const values: Record<string, unknown> = {
      ["pulls/" + seedPr]: seedPull(),
      ["pulls/" + seedPr + "/reviews?per_page=100"]: [],
      ["rulesets/31054777"]: mainRuleset,
      ["rulesets/31054779"]: branchRuleset,
      ["rulesets/31054778"]: tagRuleset,
      ["pulls/" + candidatePr + "/reviews?per_page=100"]: [],
      ["git/matching-refs/heads/" + outputBranch]: [],
      ["git/matching-refs/tags/" + outputTag]: [],
      ["pulls?" + query.toString()]: [],
      ...overrides,
    };
    if (!(path in values)) throw new Error("Unexpected canary API read: " + path);
    return values[path];
  };
}

function commonArgs(overrides: JsonObject = {}) {
  return {
    mode: "bridge" as const,
    event: nativeEvent(),
    context: context(),
    expectedSourcePr: String(sourcePr),
    image,
    setupValues: setup(),
    getSource: fakeSourceApi(),
    getCanary: fakeCanaryApi(),
    ...overrides,
  };
}

void test("protected successful Release quality push resolves exact merged PR, fresh seed and approved Docker image", async () => {
  const resolved = await resolveCanaryLanding(commonArgs());
  assert.equal(resolved.phase, "draft");
  assert.equal(resolved.sourcePr, sourcePr);
  assert.equal(resolved.sourceHeadSha, headSha);
  assert.equal(resolved.sourceMergeSha, mergeSha);
  assert.equal(resolved.seedPr, seedPr);
  assert.equal(resolved.outputTag, outputTag);
  assert.equal(resolved.image, image);
});

void test("workflow dispatch re-reads exact source and merged canary PR under zero-review policy", async () => {
  const targetQuery = new URLSearchParams({
    state: "all",
    head: "lhajoosten:" + outputBranch,
    base: "main",
    per_page: "2",
  });
  const getCanary = fakeCanaryApi({
    ["pulls/" + candidatePr]: candidatePull(),
    ["pulls/" + candidatePr + "/reviews?per_page=100"]: [],
  });
  const resolved = await resolveCanaryLanding({
    ...commonArgs({
      mode: "dispatch" as const,
      event: {
        inputs: {
          phase: "publish",
          source_pr: String(sourcePr),
          source_head_sha: headSha,
          source_merge_sha: mergeSha,
          candidate_pr: String(candidatePr),
          candidate_head_sha: candidateHeadSha,
        },
      },
      getCanary,
    }),
  });
  assert.equal(resolved.phase, "publish");
  assert.equal(resolved.candidatePr, candidatePr);
  assert.equal(resolved.candidateHeadSha, candidateHeadSha);
  assert.ok(targetQuery.toString());
});

void test("rejects non-main, unprotected, non-push, wrong workflow, failed and replay-mismatched runs", async () => {
  const cases = [
    { context: { ...context(), refProtected: "false" }, event: nativeEvent() },
    { context: { ...context(), ref: "refs/heads/feature" }, event: nativeEvent() },
    { context: context(), event: nativeEvent(run({ event: "pull_request" })) },
    { context: context(), event: nativeEvent(run({ workflow_id: 1 })) },
    { context: context(), event: nativeEvent(run({ conclusion: "failure" })) },
    { context: context(), event: nativeEvent(run({ head_sha: "7".repeat(40) })) },
  ];
  for (const entry of cases) await assert.rejects(resolveCanaryLanding(commonArgs(entry)));
});

void test("rejects a wrong source, ambiguous merge, unmerged PR, fork or missing policy-required review", async () => {
  const cases = [
    { source: fakeSourceApi({ ["pulls/" + sourcePr]: sourcePull({ number: sourcePr + 1 }) }) },
    {
      source: fakeSourceApi({
        ["commits/" + mergeSha + "/pulls?per_page=100"]: [
          { number: sourcePr },
          { number: sourcePr + 1 },
        ],
      }),
    },
    { source: fakeSourceApi({ ["pulls/" + sourcePr]: sourcePull({ merged: false }) }) },
    {
      source: fakeSourceApi({
        ["pulls/" + sourcePr]: sourcePull({
          head: { sha: headSha, repo: { id: 42, full_name: "fork/rolling-release" } },
        }),
      }),
    },
    {
      source: fakeSourceApi({
        ["pulls/" + sourcePr]: sourcePull({ merge_commit_sha: "7".repeat(40) }),
      }),
    },
    {
      canary: fakeCanaryApi({
        ["rulesets/31054777"]: {
          ...mainRuleset,
          rules: mainRuleset.rules.map((rule) =>
            rule.type === "pull_request"
              ? { ...rule, parameters: { ...rule.parameters, required_approving_review_count: 1 } }
              : rule,
          ),
        },
        ["pulls/" + seedPr + "/reviews?per_page=100"]: [],
      }),
    },
  ];
  for (const entry of cases)
    await assert.rejects(
      resolveCanaryLanding(
        commonArgs({
          getSource: entry.source ?? fakeSourceApi(),
          getCanary: entry.canary ?? fakeCanaryApi(),
        }),
      ),
    );
});

void test("native review policy allows zero-review test-canary merges and retains positive-count rejection", async () => {
  assert.deepEqual(requireReviewPolicy(0, [], headSha), []);
  assert.deepEqual(requireReviewPolicy(1, [review(headSha)], headSha), ["lhajoosten"]);
  assert.throws(() => requireReviewPolicy(1, [], headSha), /required by native policy/u);
  assert.throws(
    () => requireReviewPolicy(1, [review("7".repeat(40))], headSha),
    /required by native policy/u,
  );
  assert.throws(
    () =>
      requireReviewPolicy(
        1,
        [
          review(headSha, "APPROVED", "2027-01-01T15:00:00Z"),
          review(headSha, "CHANGES_REQUESTED", "2027-01-01T15:45:00Z"),
        ],
        headSha,
      ),
    /required by native policy/u,
  );
  assert.throws(
    () =>
      requireReviewPolicy(
        1,
        [
          review(headSha, "APPROVED", "2027-01-01T15:30:00Z", {
            user: { id: 356902848, login: "rolling-release-log[bot]", type: "Bot" },
          }),
        ],
        headSha,
      ),
    /required by native policy/u,
  );
});

void test("reports only unresolved current-head changes-requested reviews", () => {
  const decision = currentHeadReviewDecision(
    [
      review(headSha, "CHANGES_REQUESTED", "2027-01-01T15:30:00Z"),
      review(headSha, "APPROVED", "2027-01-01T15:45:00Z"),
      review("7".repeat(40), "CHANGES_REQUESTED", "2027-01-01T15:50:00Z"),
      review(headSha, "CHANGES_REQUESTED", "2027-01-01T16:00:00Z", {
        user: { id: 356902848, login: "rolling-release-log[bot]", type: "Bot" },
      }),
    ],
    headSha,
  );
  assert.deepEqual(decision.approvers, ["lhajoosten"]);
  assert.equal(decision.hasCurrentHeadChangesRequested, false);

  const unresolved = currentHeadReviewDecision([review(headSha, "CHANGES_REQUESTED")], headSha);
  assert.equal(unresolved.hasCurrentHeadChangesRequested, true);
});

void test("refuses to proceed if the native canary main review rule changes", async () => {
  await assert.rejects(
    resolveCanaryLanding(
      commonArgs({
        getCanary: fakeCanaryApi({
          ["rulesets/31054777"]: {
            ...mainRuleset,
            rules: mainRuleset.rules.map((rule) =>
              rule.type === "pull_request"
                ? {
                    ...rule,
                    parameters: { ...rule.parameters, required_approving_review_count: 1 },
                  }
                : rule,
            ),
          },
        }),
      }),
    ),
  );
});

void test("requires exact active canary output branch and tag protections before App token minting", async () => {
  await assert.rejects(
    resolveCanaryLanding(
      commonArgs({
        getCanary: fakeCanaryApi({
          ["rulesets/31054779"]: {
            ...branchRuleset,
            conditions: {
              ref_name: { include: ["refs/heads/rr-probe/not-the-output"], exclude: [] },
            },
          },
        }),
      }),
    ),
  );
  await assert.rejects(
    resolveCanaryLanding(
      commonArgs({
        getCanary: fakeCanaryApi({
          ["rulesets/31054778"]: { ...tagRuleset, enforcement: "disabled" },
        }),
      }),
    ),
  );
});

void test("refuses old RC6, non-Docker Hub images and a reused tag or proposal branch", async () => {
  assert.equal(validateCanaryImage(image), image);
  assert.throws(() =>
    validateCanaryImage("ghcr.io/lhajoosten/rolling-release@sha256:" + "c".repeat(64)),
  );
  assert.throws(() =>
    validateCanaryImage(
      "docker.io/lhajoosten/rolling-release@sha256:8a854c1ddf5c14e2428fdcbe94d31dfa79188c2dea9834814538740731567f23",
    ),
  );
  assert.throws(() => validateCanaryImage("docker.io/lhajoosten/rolling-release:latest"));
  await assert.rejects(
    resolveCanaryLanding(
      commonArgs({
        setupValues: { ...setup(), outputTag: "v0.2.1", outputBranch: "rr-probe/v0.2.1-native" },
      }),
    ),
  );
  await assert.rejects(
    resolveCanaryLanding(
      commonArgs({
        getCanary: fakeCanaryApi({
          ["git/matching-refs/heads/" + outputBranch]: [
            { ref: "refs/heads/" + outputBranch, object: { sha: candidateHeadSha } },
          ],
        }),
      }),
    ),
  );
});

void test("duplicate workflow dispatch replay is detected by a stable source-head run name", async () => {
  const name = dispatchRunName("draft", sourcePr, headSha);
  assert.equal(name, "rr-v2-draft-pr-" + sourcePr + "-" + headSha);
  assert.equal(
    await hasExistingCanaryDispatch(
      async (path) => {
        assert.match(path, /event=workflow_dispatch/u);
        return { workflow_runs: [{ display_title: "unrelated" }] };
      },
      sourcePr,
      headSha,
    ),
    false,
  );
  assert.equal(
    await hasExistingCanaryDispatch(
      async () => ({
        workflow_runs: [{ display_title: name, status: "completed", conclusion: "failure" }],
      }),
      sourcePr,
      headSha,
    ),
    true,
  );
});

void test("workflow files use the protected merge bridge, exact gate before App credentials, and no candidate checkout", async () => {
  const bridge = await readFile(
    new URL("../.github/workflows/qualify-rr-v2-publication-bridge.yml", import.meta.url),
    "utf8",
  );
  const publication = await readFile(
    new URL("../.github/workflows/qualify-rr-v2-publication.yml", import.meta.url),
    "utf8",
  );
  const harness = await readFile(
    new URL("../scripts/qualify-rr-v2-publication.mjs", import.meta.url),
    "utf8",
  );
  assert.equal(parseDocument(bridge).errors.length, 0);
  assert.equal(parseDocument(publication).errors.length, 0);
  assert.match(bridge, /workflow_run:\n\s+workflows:\n\s+- Release quality/u);
  assert.match(bridge, /github\.event\.workflow_run\.event == 'push'/u);
  assert.match(bridge, /github\.event\.workflow_run\.head_branch == 'main'/u);
  assert.match(bridge, /actions\/workflows\/qualify-rr-v2-publication\.yml\/dispatches/u);
  assert.doesNotMatch(bridge, /pull_request_target/u);
  assert.match(publication, /candidate_head_sha:/u);
  assert.match(publication, /RR_V2_CANARY_IMAGE/u);
  assert.match(publication, /RR_CANARY_SEED_PR/u);
  assert.match(publication, /RR_CANARY_SEED_SUBJECT/u);
  assert.match(publication, /RR_CANARY_CANDIDATE_PR/u);
  assert.match(harness, /required_approving_review_count/u);
  assert.match(harness, /currentHeadReviewDecision\(reviews, record\.head\)/u);
  assert.match(harness, /hasCurrentHeadChangesRequested/u);
  assert.ok(
    publication.indexOf("Verify the merged source PR and approved image") <
      publication.indexOf("Mint a short-lived token"),
  );
  assert.doesNotMatch(publication, /ref:.*github\.event\.pull_request\.head\.sha/u);
  assert.match(publication, /rr-v2-canary-dispatch\.ts:\/app\/rr-v2-canary-dispatch\.ts:ro/u);
});
