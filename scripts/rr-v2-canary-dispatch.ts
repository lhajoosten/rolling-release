import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const repository = "lhajoosten/rolling-release";
const repositoryId = 1449550207;
const canaryRepository = "lhajoosten/rr-qualification-cae28736";
const canaryRepositoryId = 1520954259;
const canaryMainRulesetId = 31054777;
const canaryMainRulesetRevision = "2027-01-01T21:15:10.418+01:00";
const canaryTagRulesetId = 31054778;
const canaryTagRulesetRevision = "2027-01-01T21:15:11.245+01:00";
const releaseQualityWorkflowId = 433199349;
const appBotId = 356902848;
const appBotLogin = "rolling-release-log[bot]";
const appBotEmail = "356902848+rolling-release-log[bot]@users.noreply.github.com";
const oldRc6Digest = "sha256:8a854c1ddf5c14e2428fdcbe94d31dfa79188c2dea9834814538740731567f23";
const fullSha = /^[a-f0-9]{40}$/u;
const dockerHubImage = /^docker\.io\/lhajoosten\/rolling-release@sha256:[a-f0-9]{64}$/u;
const outputBranchPattern = /^rr-probe\/v[0-9]+\.[0-9]+\.[0-9]+-native$/u;

export type JsonObject = Record<string, unknown>;
export type ApiGet = (path: string) => Promise<unknown>;
export type CanarySetup = {
  seedPr: number;
  seedHeadSha: string;
  seedBaseSha: string;
  seedSubject: string;
  outputBranch: string;
  outputTag: string;
  date: string;
  branchRulesetRevision: string;
};
export type CanaryLanding = CanarySetup & {
  phase: "draft" | "publish";
  sourcePr: number;
  sourceHeadSha: string;
  sourceMergeSha: string;
  seedMergeSha: string;
  candidatePr: number | null;
  candidateHeadSha: string | null;
  image: string;
};

function object(value: unknown, label: string): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid " + label + ".");
  return Object.fromEntries(Object.entries(value));
}

function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error("Invalid " + label + ".");
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid " + label + ".");
  return number;
}

function sha(value: unknown, label: string): string {
  if (typeof value !== "string" || !fullSha.test(value)) throw new Error("Invalid " + label + ".");
  return value;
}

function fullName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error("Invalid " + label + ".");
  return value;
}

export function validateCanaryImage(value: unknown): string {
  if (
    typeof value !== "string" ||
    !dockerHubImage.test(value) ||
    value.endsWith("@" + oldRc6Digest)
  )
    throw new Error("A new approved Linux amd64 Docker Hub image digest is not configured.");
  return value;
}

function parseSetup(values: JsonObject): CanarySetup {
  const seedPr = positiveInteger(values.seedPr, "fresh canary seed PR number");
  const seedHeadSha = sha(values.seedHeadSha, "fresh canary seed head");
  const seedBaseSha = sha(values.seedBaseSha, "fresh canary seed base");
  const seedSubject = fullName(values.seedSubject, "fresh canary seed subject");
  const outputBranch = fullName(values.outputBranch, "canary proposal branch");
  const outputTag = fullName(values.outputTag, "canary proposal tag");
  const date = fullName(values.date, "canary release date");
  const branchRulesetRevision = fullName(
    values.branchRulesetRevision,
    "canary branch ruleset revision",
  );
  if (
    seedPr !== 1 ||
    !/^(feat|fix|perf|docs|refactor|test|chore)\([a-z0-9-]+\): .+$/u.test(seedSubject) ||
    !outputBranchPattern.test(outputBranch) ||
    outputBranch !== "rr-probe/" + outputTag + "-native" ||
    !/^v[0-9]+\.[0-9]+\.[0-9]+$/u.test(outputTag) ||
    outputTag === "v0.2.1" ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(date) ||
    !Number.isFinite(Date.parse(branchRulesetRevision))
  )
    throw new Error("The canary target must be a fresh, owner-configured proposal.");
  return {
    seedPr,
    seedHeadSha,
    seedBaseSha,
    seedSubject,
    outputBranch,
    outputTag,
    date,
    branchRulesetRevision,
  };
}

function contextIsProtectedMain(context: JsonObject) {
  if (
    context.repository !== repository ||
    String(context.repositoryId) !== String(repositoryId) ||
    context.ref !== "refs/heads/main" ||
    context.refProtected !== "true"
  )
    throw new Error("The canary trigger is not running on protected Rolling Release main.");
}

function irrelevantReview(value: JsonObject, headSha: string) {
  return (
    value.commit_id !== headSha ||
    !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(String(value.state))
  );
}
function invalidMainRuleset(ruleset: JsonObject) {
  return (
    ruleset.id !== canaryMainRulesetId ||
    ruleset.source !== canaryRepository ||
    ruleset.target !== "branch" ||
    ruleset.enforcement !== "active" ||
    Date.parse(String(ruleset.updated_at)) !== Date.parse(canaryMainRulesetRevision)
  );
}
function invalidLanding(pr: JsonObject) {
  return (
    pr.state !== "closed" ||
    pr.merged !== true ||
    typeof pr.merged_at !== "string" ||
    typeof pr.merge_commit_sha !== "string" ||
    !fullSha.test(pr.merge_commit_sha)
  );
}
function wrongProposalRefs(
  head: JsonObject,
  base: JsonObject,
  setup: CanarySetup,
  candidateHeadSha: string,
  seedMergeSha: string,
) {
  const baseRepo = object(base.repo, "canary proposal base repository");
  const headRepo = object(head.repo, "canary proposal head repository");
  return (
    head.ref !== setup.outputBranch ||
    head.sha !== candidateHeadSha ||
    headRepo.id !== canaryRepositoryId ||
    headRepo.full_name !== canaryRepository ||
    base.ref !== "main" ||
    base.sha !== seedMergeSha ||
    baseRepo.id !== canaryRepositoryId ||
    baseRepo.full_name !== canaryRepository
  );
}
function isLatestReview(timestamp: string, previous: JsonObject | undefined) {
  const time = Date.parse(timestamp);
  if (!Number.isFinite(time)) throw new Error("A current-head review timestamp is invalid.");
  return (
    !previous ||
    time >= Date.parse(typeof previous.submitted_at === "string" ? previous.submitted_at : "")
  );
}

export function currentHeadReviewDecision(reviews: unknown[], headSha: string) {
  const latestByReviewer = new Map<number, JsonObject>();
  for (const value of reviews.map((item) => object(item, "pull request review"))) {
    const user = object(value.user, "review user");
    if (
      user.type !== "User" ||
      typeof user.id !== "number" ||
      typeof value.submitted_at !== "string" ||
      !Number.isSafeInteger(user.id) ||
      irrelevantReview(value, headSha)
    )
      continue;
    const id = user.id;
    if (isLatestReview(value.submitted_at, latestByReviewer.get(id)))
      latestByReviewer.set(id, value);
  }
  const latest = [...latestByReviewer.values()];
  return {
    approvers: latest
      .filter((review) => review.state === "APPROVED")
      .map((review) => String(object(review.user, "review user").login))
      .toSorted(),
    hasCurrentHeadChangesRequested: latest.some((review) => review.state === "CHANGES_REQUESTED"),
  };
}

export function reviewApproversOnHead(reviews: unknown[], headSha: string): string[] {
  return currentHeadReviewDecision(reviews, headSha).approvers;
}

export function requireReviewPolicy(
  requiredApprovals: number,
  reviews: unknown[],
  headSha: string,
): string[] {
  if (!Number.isSafeInteger(requiredApprovals) || requiredApprovals < 0)
    throw new Error("Invalid native required-review count.");
  const decision = currentHeadReviewDecision(reviews, headSha);
  if (decision.hasCurrentHeadChangesRequested || decision.approvers.length < requiredApprovals)
    throw new Error("The exact PR head lacks approvals required by native policy.");
  return requiredApprovals === 0 ? [] : decision.approvers.slice(0, requiredApprovals);
}

export function normalizeNativeSquashMessage(
  message: unknown,
  expectedTitle: string,
  pullNumber: number,
): string {
  if (
    typeof message !== "string" ||
    !expectedTitle ||
    !Number.isSafeInteger(pullNumber) ||
    pullNumber <= 0
  )
    throw new Error("Invalid native squash message evidence.");
  const providerMessage = message.replaceAll("\r\n", "\n");
  const withoutFinalNewline = providerMessage.endsWith("\n")
    ? providerMessage.slice(0, -1)
    : providerMessage;
  const expected =
    expectedTitle +
    " (#" +
    pullNumber +
    ")\n\nCo-authored-by: " +
    appBotLogin +
    " <" +
    appBotEmail +
    ">";
  if (withoutFinalNewline !== expected)
    throw new Error(
      "Native squash subject or verified GitHub App trailer differs from the proposal.",
    );
  return expectedTitle;
}

function invalidScope(refs: JsonObject, ruleset: JsonObject, include: string) {
  return (
    !Array.isArray(refs.include) ||
    !refs.include.includes(include) ||
    !Array.isArray(refs.exclude) ||
    refs.exclude.length !== 0 ||
    (ruleset.bypass_actors !== undefined &&
      (!Array.isArray(ruleset.bypass_actors) || ruleset.bypass_actors.length !== 0))
  );
}
async function canaryRequiredApprovals(get: ApiGet): Promise<number> {
  const ruleset = object(await get("rulesets/" + canaryMainRulesetId), "canary main ruleset");
  const conditions = object(ruleset.conditions, "canary main ruleset conditions");
  const refs = object(conditions.ref_name, "canary main ruleset refs");
  const rules = array(ruleset.rules, "canary main ruleset rules").map((value) =>
    object(value, "canary main ruleset rule"),
  );
  const pullRule = rules.find((rule) => rule.type === "pull_request");
  const parameters = pullRule ? object(pullRule.parameters, "canary main PR rules") : {};
  const required = parameters.required_approving_review_count;
  if (
    invalidMainRuleset(ruleset) ||
    invalidScope(refs, ruleset, "refs/heads/main") ||
    typeof required !== "number" ||
    !Number.isSafeInteger(required) ||
    required < 0 ||
    parameters.required_review_thread_resolution !== true ||
    !["deletion", "non_fast_forward", "required_linear_history"].every((type) =>
      rules.some((rule) => rule.type === type),
    )
  )
    throw new Error("The verified zero-review canary main policy changed.");
  return required;
}

async function verifyCanaryPublicationProtections(get: ApiGet, setup: CanarySetup) {
  const expected = [
    {
      id: 31054779,
      target: "branch",
      revision: setup.branchRulesetRevision,
      include: "refs/heads/" + setup.outputBranch,
    },
    {
      id: canaryTagRulesetId,
      target: "tag",
      revision: canaryTagRulesetRevision,
      include: "refs/tags/v*",
    },
  ];
  for (const policy of expected) {
    const ruleset = object(await get("rulesets/" + policy.id), "canary publication ruleset");
    const conditions = object(ruleset.conditions, "canary publication ruleset conditions");
    const refs = object(conditions.ref_name, "canary publication refs");
    const rules = array(ruleset.rules, "canary publication rules").map((value) =>
      object(value, "canary publication rule"),
    );
    if (
      ruleset.id !== policy.id ||
      ruleset.source !== canaryRepository ||
      ruleset.target !== policy.target ||
      ruleset.enforcement !== "active" ||
      Date.parse(String(ruleset.updated_at)) !== Date.parse(policy.revision) ||
      invalidScope(refs, ruleset, policy.include) ||
      !["update", "deletion"].every((type) => rules.some((rule) => rule.type === type))
    )
      throw new Error("The exact active canary branch or tag protection changed.");
  }
}

async function verifyReviewPolicy(
  get: ApiGet,
  pullNumber: number,
  headSha: string,
  requiredApprovals: number,
) {
  const reviews = array(
    await get("pulls/" + pullNumber + "/reviews?per_page=100"),
    "pull request reviews",
  );
  if (reviews.length >= 100) throw new Error("Review history is too long to verify safely.");
  requireReviewPolicy(requiredApprovals, reviews, headSha);
}

function foreignPull(
  headRepo: JsonObject,
  baseRepo: JsonObject,
  base: JsonObject,
  id: number,
  name: string,
) {
  return (
    headRepo.id !== id ||
    headRepo.full_name !== name ||
    base.ref !== "main" ||
    baseRepo.id !== id ||
    baseRepo.full_name !== name
  );
}
async function requiredSourceApprovals(get: ApiGet) {
  const rules = array(await get("rules/branches/main"), "source rules")
    .map((value) => object(value, "source rule"))
    .filter((rule) => rule.type === "pull_request");
  if (
    rules.length !== 1 ||
    rules[0]?.ruleset_id !== 29364551 ||
    rules[0].ruleset_source !== repository
  )
    throw new Error("Unexpected source review rules.");
  const sourceProtection = object(rules[0].parameters, "source main required review policy");
  const sourceRequiredApprovals = sourceProtection.required_approving_review_count;
  if (
    typeof sourceRequiredApprovals !== "number" ||
    !Number.isSafeInteger(sourceRequiredApprovals) ||
    sourceRequiredApprovals < 0
  )
    throw new Error("The source main review policy could not be read safely.");
  return sourceRequiredApprovals;
}
async function verifySourcePull(
  get: ApiGet,
  sourcePr: number,
  sourceHeadSha: string,
  sourceMergeSha: string,
) {
  const pr = object(await get("pulls/" + sourcePr), "source pull request");
  const head = object(pr.head, "source pull request head");
  const base = object(pr.base, "source pull request base");
  const headRepo = object(head.repo, "source head repository");
  const baseRepo = object(base.repo, "source base repository");

  if (
    pr.number !== sourcePr ||
    pr.state !== "closed" ||
    pr.merged !== true ||
    typeof pr.merged_at !== "string" ||
    pr.merge_commit_sha !== sourceMergeSha ||
    head.sha !== sourceHeadSha ||
    foreignPull(headRepo, baseRepo, base, repositoryId, repository) ||
    object(pr.merged_by, "source merge actor").type !== "User"
  )
    throw new Error("Native source PR readback does not match the exact protected main landing.");

  const sourceRequiredApprovals = await requiredSourceApprovals(get);
  await verifyReviewPolicy(get, sourcePr, sourceHeadSha, sourceRequiredApprovals);
}

async function verifyFreshCanarySeed(get: ApiGet, setup: CanarySetup, requiredApprovals: number) {
  const pr = object(await get("pulls/" + setup.seedPr), "canary seed pull request");
  const head = object(pr.head, "canary seed head");
  const base = object(pr.base, "canary seed base");
  const headRepo = object(head.repo, "canary seed head repository");
  const baseRepo = object(base.repo, "canary seed base repository");
  if (
    pr.number !== setup.seedPr ||
    pr.title !== setup.seedSubject ||
    invalidLanding(pr) ||
    head.sha !== setup.seedHeadSha ||
    base.sha !== setup.seedBaseSha ||
    foreignPull(headRepo, baseRepo, base, canaryRepositoryId, canaryRepository)
  )
    throw new Error("The fresh canary seed is not the exact reviewed main landing.");
  await verifyReviewPolicy(get, setup.seedPr, setup.seedHeadSha, requiredApprovals);
  return pr;
}

async function verifyFreshProposalTarget(get: ApiGet, setup: CanarySetup) {
  const query = new URLSearchParams({
    state: "all",
    head: "lhajoosten:" + setup.outputBranch,
    base: "main",
    per_page: "2",
  });
  const pulls = array(await get("pulls?" + query.toString()), "existing canary proposal pulls").map(
    (value) => object(value, "existing canary proposal pull"),
  );
  const branches = array(
    await get("git/matching-refs/heads/" + setup.outputBranch),
    "canary proposal branch refs",
  ).map((value) => object(value, "canary proposal branch ref"));
  const tags = array(
    await get("git/matching-refs/tags/" + setup.outputTag),
    "canary proposal tag refs",
  ).map((value) => object(value, "canary proposal tag ref"));
  if (
    pulls.length > 0 ||
    branches.some((ref) => ref.ref === "refs/heads/" + setup.outputBranch) ||
    tags.some((ref) => ref.ref === "refs/tags/" + setup.outputTag)
  )
    throw new Error("A canary proposal branch, PR or tag already exists; refusing a duplicate.");
}

async function verifyMergedCanaryProposal(
  get: ApiGet,
  setup: CanarySetup,
  { candidatePr, candidateHeadSha }: { candidatePr: number; candidateHeadSha: string },
  seedMergeSha: string,
  requiredApprovals: number,
) {
  if (candidatePr <= setup.seedPr)
    throw new Error("The canary proposal PR must be newer than its seed PR.");
  const pr = object(await get("pulls/" + candidatePr), "canary proposal pull request");
  const head = object(pr.head, "canary proposal head");
  const base = object(pr.base, "canary proposal base");
  const mergedBy = object(pr.merged_by, "canary proposal merge actor");
  if (
    pr.number !== candidatePr ||
    invalidLanding(pr) ||
    wrongProposalRefs(head, base, setup, candidateHeadSha, seedMergeSha) ||
    object(pr.user, "canary proposal author").id !== appBotId ||
    object(pr.user, "canary proposal author").login !== appBotLogin ||
    pr.title !== "chore(release): " + setup.outputTag ||
    mergedBy.type !== "User"
  )
    throw new Error("Native canary PR readback does not match the exact reviewed landing.");
  await verifyReviewPolicy(get, candidatePr, candidateHeadSha, requiredApprovals);
}

export function dispatchRunName(
  phase: "draft" | "publish",
  sourcePr: number,
  sourceHeadSha: string,
) {
  return "rr-v2-" + phase + "-pr-" + sourcePr + "-" + sourceHeadSha;
}

export async function hasExistingCanaryDispatch(
  get: ApiGet,
  sourcePr: number,
  sourceHeadSha: string,
): Promise<boolean> {
  const expectedName = dispatchRunName("draft", sourcePr, sourceHeadSha);
  for (let page = 1; page <= 20; page += 1) {
    const response = object(
      await get(
        "actions/workflows/qualify-rr-v2-publication.yml/runs?event=workflow_dispatch&branch=main&per_page=100&page=" +
          page,
      ),
      "qualification workflow runs",
    );
    const runs = array(response.workflow_runs, "qualification workflow runs");
    if (
      runs.some(
        (value) => object(value, "qualification workflow run").display_title === expectedName,
      )
    )
      return true;
    if (runs.length < 100) return false;
  }
  throw new Error("Too many qualification runs to prove replay safety.");
}

function verifiedQualityRun(event: JsonObject) {
  const run = object(event.workflow_run, "completed workflow run");
  if (
    run.workflow_id !== releaseQualityWorkflowId ||
    run.name !== "Release quality" ||
    run.event !== "push" ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.head_branch !== "main"
  )
    throw new Error("The source workflow run is not a successful protected-main quality run.");
  const runSha = sha(run.head_sha, "quality run head");
  const headRepository = object(run.head_repository, "quality run repository");
  if (headRepository.id !== repositoryId || headRepository.full_name !== repository)
    throw new Error("The source workflow run came from another repository.");
  return runSha;
}
async function bridgeInputs(event: JsonObject, expectedSourcePr: number, getSource: ApiGet) {
  const runSha = verifiedQualityRun(event);
  const sourcePr = expectedSourcePr;
  const associated = array(
    await getSource("commits/" + runSha + "/pulls?per_page=100"),
    "pull requests associated with the merge commit",
  ).map((value) => object(value, "associated pull request"));
  if (associated.length !== 1 || associated[0]?.number !== expectedSourcePr)
    throw new Error("The protected-main commit does not identify the configured source PR.");
  const pr = object(await getSource("pulls/" + sourcePr), "source pull request");
  const head = object(pr.head, "source pull request head");
  return {
    phase: "draft" as const,
    sourcePr,
    sourceHeadSha: sha(head.sha, "source PR head"),
    sourceMergeSha: runSha,
    candidatePr: null,
    candidateHeadSha: null,
  };
}
function dispatchInputs(event: JsonObject, expectedSourcePr: number) {
  let candidatePr: number | null = null;
  let candidateHeadSha: string | null = null;
  const inputs = object(event.inputs, "workflow dispatch inputs");
  if (inputs.phase !== "draft" && inputs.phase !== "publish")
    throw new Error("Invalid canary phase.");
  const phase = inputs.phase;
  const sourcePr = positiveInteger(inputs.source_pr, "dispatch source PR number");
  const sourceHeadSha = sha(inputs.source_head_sha, "dispatch source PR head");
  const sourceMergeSha = sha(inputs.source_merge_sha, "dispatch source merge");
  if (sourcePr !== expectedSourcePr)
    throw new Error("The dispatch source PR differs from the owner-configured PR.");
  if (phase === "publish") {
    candidatePr = positiveInteger(inputs.candidate_pr, "merged canary proposal PR number");
    candidateHeadSha = sha(inputs.candidate_head_sha, "merged canary proposal head");
  } else if (inputs.candidate_pr || inputs.candidate_head_sha) {
    throw new Error("A draft dispatch cannot include a previously merged proposal.");
  }
  return { phase, sourcePr, sourceHeadSha, sourceMergeSha, candidatePr, candidateHeadSha } as const;
}
export async function resolveCanaryLanding(args: {
  mode: "bridge" | "dispatch";
  event: unknown;
  context: JsonObject;
  expectedSourcePr: unknown;
  image: unknown;
  setupValues: JsonObject;
  getSource: ApiGet;
  getCanary: ApiGet;
}): Promise<CanaryLanding> {
  contextIsProtectedMain(args.context);
  const expectedSourcePr = positiveInteger(args.expectedSourcePr, "approved source PR number");
  const image = validateCanaryImage(args.image);
  const setup = parseSetup(args.setupValues);
  const event = object(args.event, "GitHub event");
  const { phase, sourcePr, sourceHeadSha, sourceMergeSha, candidatePr, candidateHeadSha } =
    args.mode === "bridge"
      ? await bridgeInputs(event, expectedSourcePr, args.getSource)
      : dispatchInputs(event, expectedSourcePr);
  await verifySourcePull(args.getSource, sourcePr, sourceHeadSha, sourceMergeSha);
  const requiredApprovals = await canaryRequiredApprovals(args.getCanary);
  await verifyCanaryPublicationProtections(args.getCanary, setup);
  const seed = await verifyFreshCanarySeed(args.getCanary, setup, requiredApprovals);
  if (phase === "draft") await verifyFreshProposalTarget(args.getCanary, setup);
  else
    await verifyMergedCanaryProposal(
      args.getCanary,
      setup,
      { candidatePr: candidatePr!, candidateHeadSha: candidateHeadSha! },
      sha(seed.merge_commit_sha, "canary seed merge"),
      requiredApprovals,
    );

  return {
    ...setup,
    phase,
    sourcePr,
    sourceHeadSha,
    sourceMergeSha,
    candidatePr,
    candidateHeadSha,
    image,
    seedMergeSha: sha(seed.merge_commit_sha, "canary seed merge"),
  };
}

async function readEvidence(path: string, token?: string): Promise<unknown> {
  const repo = token === undefined ? canaryRepository : repository;
  const response = await fetch("https://api.github.com/repos/" + repo + "/" + path, {
    headers: {
      ...(token === undefined ? {} : { authorization: "Bearer " + token }),
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "rolling-release-canary-guard",
    },
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error("GitHub evidence read failed (" + response.status + ").");
  return response.json();
}

function setupFromEnvironment(): JsonObject {
  return {
    seedPr: process.env.RR_V2_CANARY_SEED_PR,
    seedHeadSha: process.env.RR_V2_CANARY_SEED_HEAD_SHA,
    seedBaseSha: process.env.RR_V2_CANARY_SEED_BASE_SHA,
    seedSubject: process.env.RR_V2_CANARY_SEED_SUBJECT,
    outputBranch: process.env.RR_V2_CANARY_OUTPUT_BRANCH,
    outputTag: process.env.RR_V2_CANARY_OUTPUT_TAG,
    date: process.env.RR_V2_CANARY_DATE,
    branchRulesetRevision: process.env.RR_V2_CANARY_BRANCH_RULESET_REVISION,
  };
}

async function main() {
  const mode = process.argv[2];
  if (mode !== "bridge" && mode !== "dispatch")
    throw new Error("Expected bridge or dispatch mode.");
  const token = process.env.GITHUB_TOKEN ?? "";
  if (!token) throw new Error("A scoped read token is required.");
  const eventPath = process.env.GITHUB_EVENT_PATH ?? "";
  const event = object(JSON.parse(await readFile(eventPath, "utf8")), "GitHub event");
  const landing = await resolveCanaryLanding({
    mode,
    event,
    context: {
      repository: process.env.GITHUB_REPOSITORY,
      repositoryId: process.env.GITHUB_REPOSITORY_ID,
      ref: process.env.GITHUB_REF,
      refProtected: process.env.GITHUB_REF_PROTECTED,
    },
    expectedSourcePr: process.env.RR_V2_CANARY_SOURCE_PR,
    image: process.env.RR_V2_CANARY_IMAGE,
    setupValues: setupFromEnvironment(),
    getSource: (path) => readEvidence(path, token),
    getCanary: (path) => readEvidence(path),
  });

  if (
    mode === "bridge" &&
    (await hasExistingCanaryDispatch(
      (path) => readEvidence(path, token),
      landing.sourcePr,
      landing.sourceHeadSha,
    ))
  )
    throw new Error("A canary draft dispatch already exists for this exact source head.");

  await writeOutputs(landing);
}
async function writeOutputs(landing: CanaryLanding) {
  const outputPath = process.env.GITHUB_OUTPUT ?? "";
  if (!outputPath) throw new Error("GitHub Actions output path is missing.");
  await appendFile(
    outputPath,
    [
      "ready=true",
      "source_pr=" + landing.sourcePr,
      "source_head_sha=" + landing.sourceHeadSha,
      "source_merge_sha=" + landing.sourceMergeSha,
      "candidate_pr=" + (landing.candidatePr ?? ""),
      "candidate_head_sha=" + (landing.candidateHeadSha ?? ""),
      "seed_pr=" + landing.seedPr,
      "seed_head_sha=" + landing.seedHeadSha,
      "seed_base_sha=" + landing.seedBaseSha,
      "seed_subject=" + landing.seedSubject,
      "seed_merge_sha=" + landing.seedMergeSha,
      "output_branch=" + landing.outputBranch,
      "output_tag=" + landing.outputTag,
      "date=" + landing.date,
      "branch_ruleset_revision=" + landing.branchRulesetRevision,
      "image=" + landing.image,
      "",
    ].join("\n"),
  );
  console.log(
    "Verified source PR " +
      landing.sourcePr +
      " and fresh canary seed PR " +
      landing.seedPr +
      "; proposal target " +
      landing.outputTag +
      " is " +
      landing.phase +
      "-ready.",
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Canary dispatch verification failed.");
    process.exitCode = 1;
  });
}
