import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const sha = /^[a-f0-9]{40}$/u;
const digest = /^sha256:[a-f0-9]{64}$/u;
const repository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
function obj(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Invalid rehearsal evidence object");
  return Object.fromEntries(Object.entries(value));
}
function str(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value))
    throw new Error("Invalid rehearsal evidence value");
  return value;
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new Error("Invalid rehearsal evidence number");
  return value;
}

type EvidenceObject = Record<string, unknown>;

function parsePullRequests(e: EvidenceObject) {
  const releasePr = number(e.releasePr);
  const oldPr = number(e.oldPr);
  const newPr = number(e.newPr);
  const afterPr = number(e.afterPr);
  const newTriggerPr = number(e.newTriggerPr);
  const newHead = str(e.newHead, sha);
  if (new Set([releasePr, oldPr, newPr]).size !== 3)
    throw new Error("Rehearsal PRs must be distinct");
  return { releasePr, oldPr, newPr, afterPr, newTriggerPr, newHead };
}

function parseRuns(value: unknown) {
  const runs = obj(value);
  const ids = {
    publication: number(runs.publication),
    retry: number(runs.retry),
    oldReplay: number(runs.oldReplay),
    newProposal: number(runs.newProposal),
    pinPreview: number(runs.pinPreview),
    freshCheck: number(runs.freshCheck),
    alteredCheck: number(runs.alteredCheck),
  };
  if (new Set(Object.values(ids)).size !== 7) throw new Error("Rehearsal runs must be distinct");
  return ids;
}

// The historical observations are an operator attestation; GitHub cannot reconstruct
// a deleted or interrupted release's prior state from the current state alone.
function verifyObservations(
  value: unknown,
  imageDigest: string,
  previous: string,
  candidate: string,
) {
  const observed = obj(value);
  const expected = {
    interruptedDigest: imageDigest,
    retriedDigest: imageDigest,
    releaseBeforeRetry: "absent",
    releaseAfterRetry: "present",
    failedPromotionBefore: previous,
    failedPromotionAfter: previous,
    rollbackTarget: previous,
    oldProposalReplay: "passed",
    newProducer: candidate,
    rollbackWithOpenProposal: "passed",
  };
  if (Object.entries(expected).some(([field, expectedValue]) => observed[field] !== expectedValue))
    throw new Error("Incomplete or conflicting operator observations");
}

export function parseEvidence(value: unknown, expectedRepo: string, expectedCandidate: string) {
  const e = obj(value);
  const repo = str(e.repository, repository);
  const candidate = str(e.candidate, sha);
  const previous = str(e.previous, sha);
  if (repo !== expectedRepo || candidate !== expectedCandidate || previous === candidate)
    throw new Error("Rehearsal identity mismatch");
  const pulls = parsePullRequests(e);
  const landing = str(e.landing, sha);
  const version = str(e.version, /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u);
  const imageDigest = str(e.imageDigest, digest);
  const runs = parseRuns(e.runs);
  verifyObservations(e.observed, imageDigest, previous, candidate);
  return { repo, candidate, previous, ...pulls, landing, version, imageDigest, ...runs };
}

type Get = (path: string) => Promise<unknown>;
type Evidence = ReturnType<typeof parseEvidence>;

function assertPullIdentity(pull: EvidenceObject, id: number, repo: string, merged: boolean) {
  const base = obj(pull.base);
  const head = obj(pull.head);
  if (
    pull.number !== id ||
    (merged && pull.merged !== true) ||
    base.ref !== "main" ||
    obj(base.repo).full_name !== repo ||
    head.ref !== "release/next" ||
    obj(head.repo).full_name !== repo ||
    obj(pull.user).type !== "Bot"
  )
    throw new Error("Rehearsal pull identity mismatch");
}

async function assertReviewedHead(get: Get, id: number, reviewedHead: string) {
  const commits = await get(`pulls/${id}/commits?per_page=100`);
  if (
    !Array.isArray(commits) ||
    commits.length >= 100 ||
    !commits.some((commit: unknown) => obj(commit).sha === reviewedHead)
  )
    throw new Error("Recorded proposal head is unavailable in the PR history");
}

async function reviewedPull(
  get: Get,
  repo: string,
  id: number,
  { producer, merged, reviewedHead }: { producer: string; merged: boolean; reviewedHead?: string },
) {
  const pull = obj(await get(`pulls/${id}`));
  assertPullIdentity(pull, id, repo, merged);
  const headSha = reviewedHead ?? str(obj(pull.head).sha, sha);
  if (reviewedHead) await assertReviewedHead(get, id, reviewedHead);
  const file = obj(await get(`contents/.rolling-release/review.json?ref=${headSha}`));
  if (file.encoding !== "base64" || typeof file.content !== "string")
    throw new Error("Rehearsal review unavailable");
  const review = obj(JSON.parse(Buffer.from(file.content, "base64").toString("utf8")));
  if (review.producer !== producer || review.repository !== repo || review.branch !== "main")
    throw new Error("Rehearsal producer mismatch");
  return { pull, review };
}

function assertReleasedProposal(released: Awaited<ReturnType<typeof reviewedPull>>, e: Evidence) {
  if (
    released.pull.merge_commit_sha !== e.landing ||
    `v${String(released.review.version)}` !== e.version ||
    released.review.publishImage === false
  )
    throw new Error("Rehearsal landing or image policy mismatch");
}

function isMergedIntoMain(pull: EvidenceObject, id: number, repo: string) {
  return (
    pull.number === id &&
    pull.merged === true &&
    obj(pull.base).ref === "main" &&
    obj(obj(pull.base).repo).full_name === repo
  );
}

async function verifyMainAdvance(e: Evidence, get: Get) {
  const advanced = obj(await get(`pulls/${e.afterPr}`));
  const advancedSha = str(advanced.merge_commit_sha, sha);
  if (
    !isMergedIntoMain(advanced, e.afterPr, e.repo) ||
    advancedSha === e.landing ||
    obj(await get(`compare/${e.landing}...${advancedSha}`)).status !== "ahead"
  )
    throw new Error("Main did not advance after the release landing");
  return advancedSha;
}

async function verifyPublishedRelease(e: Evidence, get: Get, body: unknown) {
  const tag = obj(await get(`git/ref/tags/${e.version}`));
  if (obj(tag.object).type !== "commit" || obj(tag.object).sha !== e.landing)
    throw new Error("Rehearsal tag mismatch");
  const release = obj(await get(`releases/tags/${e.version}`));
  if (
    release.tag_name !== e.version ||
    release.name !== e.version ||
    release.body !== body ||
    release.draft !== false ||
    release.prerelease !== false
  )
    throw new Error("Rehearsal release mismatch");
}

async function verifyCaller(get: Get, commit: string, caller: string, error: string) {
  const file = obj(await get(`contents/.github/workflows/rolling-release.yaml?ref=${commit}`));
  if (
    file.encoding !== "base64" ||
    typeof file.content !== "string" ||
    Buffer.from(file.content, "base64").toString("utf8") !== caller
  )
    throw new Error(error);
}

async function verifyLeafJob(
  get: Get,
  runId: number,
  name: string,
  conclusion: string,
  error: string,
) {
  const response = obj(await get(`actions/runs/${runId}/jobs?per_page=100`));
  if (
    !Array.isArray(response.jobs) ||
    response.total_count !== response.jobs.length ||
    !response.jobs.some(
      (job: unknown) => obj(job).name === name && obj(job).conclusion === conclusion,
    )
  )
    throw new Error(error);
}

function referencesWorkflow(run: EvidenceObject, path: string, candidate: string) {
  return (
    Array.isArray(run.referenced_workflows) &&
    run.referenced_workflows.some(
      (workflow: unknown) => obj(workflow).sha === candidate && obj(workflow).path === path,
    )
  );
}

type RehearsalEvent = "push" | "pull_request" | "workflow_dispatch";

function validCallerPath(path: unknown) {
  return (
    path === ".github/workflows/rolling-release.yaml" ||
    String(path).startsWith(".github/workflows/rolling-release.yaml@")
  );
}

function assertRunIdentity(
  run: EvidenceObject,
  runId: number,
  conclusion: string,
  {
    event,
    runIdentity,
    candidate,
  }: { event: RehearsalEvent; runIdentity: string | number; candidate: string },
) {
  const workflow = event === "pull_request" ? "release-quality" : "release-cycle";
  const path = `lhajoosten/rolling-release/.github/workflows/${workflow}.yaml@consumer-rehearsal-v1`;
  if (
    run.id !== runId ||
    run.status !== "completed" ||
    run.conclusion !== conclusion ||
    run.event !== event ||
    run.display_title !== `release:${runIdentity}` ||
    !validCallerPath(run.path) ||
    !referencesWorkflow(run, path, candidate)
  )
    throw new Error("Rehearsal run identity mismatch");
}

function callerCommitForRun(
  run: EvidenceObject,
  event: RehearsalEvent,
  runIdentity: string | number,
  associated: EvidenceObject,
  context: RunContext,
) {
  const runHead = str(run.head_sha, sha);
  if (event === "push") {
    if (runHead !== runIdentity || run.head_branch !== "main" || associated.merged !== true)
      throw new Error("Rehearsal event head mismatch");
    return str(associated.merge_commit_sha, sha);
  }
  if (event === "pull_request") {
    if (runHead !== context.evidence.newHead || run.head_branch !== "release/next")
      throw new Error("Rehearsal proposal check head mismatch");
    return str(context.proposalSource, sha);
  }
  if (run.head_branch !== "main" || runHead !== context.advancedSha)
    throw new Error("Rehearsal dispatch branch mismatch");
  return runHead;
}

type ExpectedRun = readonly [
  runId: number,
  conclusion: string,
  event: RehearsalEvent,
  jobName: string,
  pull: number,
];
type RunContext = {
  evidence: Evidence;
  advancedSha: string;
  proposalSource: unknown;
  caller: string;
  get: Get;
};

async function verifyRecordedRun(
  [runId, conclusion, event, jobName, pr]: ExpectedRun,
  associated: EvidenceObject,
  context: RunContext,
) {
  const { get, evidence, caller } = context;
  const runIdentity = event === "push" ? str(associated.merge_commit_sha, sha) : pr;
  const run = obj(await get(`actions/runs/${runId}`));
  assertRunIdentity(run, runId, conclusion, { event, runIdentity, candidate: evidence.candidate });
  const commit = callerCommitForRun(run, event, runIdentity, associated, context);
  await verifyCaller(get, commit, caller, "Rehearsal caller differs from the reviewed template");
  await verifyLeafJob(get, runId, jobName, conclusion, "Rehearsal leaf job mismatch");
}

async function callerTemplate(ref: string) {
  const template = await readFile(
    new URL("../examples/release-cycle.yaml", import.meta.url),
    "utf8",
  );
  return template.replaceAll(/(release-(?:cycle|quality)\.yaml@)[0-9a-f]{40}$/gmu, `$1${ref}`);
}

async function verifyPinPreview(e: Evidence, get: Get) {
  const pin = obj(await get(`actions/runs/${e.pinPreview}`));
  const path = `lhajoosten/rolling-release/.github/workflows/release-cycle.yaml@${e.candidate}`;
  if (
    pin.id !== e.pinPreview ||
    pin.status !== "completed" ||
    pin.conclusion !== "success" ||
    pin.event !== "workflow_dispatch" ||
    pin.head_branch !== "main" ||
    pin.display_title !== "release:preview" ||
    !referencesWorkflow(pin, path, e.candidate)
  )
    throw new Error("Immutable pin preview mismatch");
  const commit = str(pin.head_sha, sha);
  const caller = await callerTemplate(e.candidate);
  await verifyCaller(get, commit, caller, "Immutable pin caller mismatch");
  await verifyLeafJob(
    get,
    e.pinPreview,
    "release / propose / propose",
    "success",
    "Immutable pin preview job mismatch",
  );
}

export async function verifyEvidence(
  value: unknown,
  repo: string,
  candidate: string,
  get: Get,
  registryDigest: string,
) {
  const e = parseEvidence(value, repo, candidate);
  if (registryDigest !== e.imageDigest)
    throw new Error("Registry digest differs from rehearsal evidence");
  const released = await reviewedPull(get, repo, e.releasePr, {
    producer: e.candidate,
    merged: true,
  });
  assertReleasedProposal(released, e);
  const old = await reviewedPull(get, repo, e.oldPr, { producer: e.previous, merged: true });
  const next = await reviewedPull(get, repo, e.newPr, {
    producer: e.candidate,
    merged: false,
    reviewedHead: e.newHead,
  });
  const trigger = obj(await get(`pulls/${e.newTriggerPr}`));
  if (
    !isMergedIntoMain(trigger, e.newTriggerPr, repo) ||
    trigger.merge_commit_sha !== next.review.source
  )
    throw new Error("New proposal trigger mismatch");
  const advancedSha = await verifyMainAdvance(e, get);
  await verifyPublishedRelease(e, get, released.pull.body);

  const caller = await callerTemplate("consumer-rehearsal-v1");
  const context = { evidence: e, advancedSha, proposalSource: next.review.source, caller, get };
  const pulls = new Map([
    [e.releasePr, released.pull],
    [e.oldPr, old.pull],
    [e.newPr, next.pull],
  ]);
  const runs: ExpectedRun[] = [
    [e.publication, "failure", "push", "release / publish / publish", e.releasePr],
    [e.retry, "success", "workflow_dispatch", "release / publish / publish", e.releasePr],
    [e.oldReplay, "success", "push", "release / publish / publish", e.oldPr],
    [e.freshCheck, "success", "pull_request", "proposal-check / proposal", e.newPr],
    [e.alteredCheck, "failure", "pull_request", "proposal-check / proposal", e.newPr],
    [e.newProposal, "success", "push", "release / propose / propose", e.newTriggerPr],
  ];
  for (const run of runs) {
    await verifyRecordedRun(run, pulls.get(run[4]) ?? trigger, context);
  }
  await verifyPinPreview(e, get);
}

async function registryToken(image: string) {
  const credential = process.env.GHCR_READ_TOKEN;
  const actor = process.env.GITHUB_ACTOR;
  const headers =
    credential && actor
      ? { authorization: `Basic ${Buffer.from(`${actor}:${credential}`).toString("base64")}` }
      : {};
  const auth = await fetch(
    `https://ghcr.io/token?scope=${encodeURIComponent(`repository:${image}:pull`)}`,
    { headers, redirect: "error" },
  );
  if (!auth.ok) throw new Error("Public registry authentication failed");
  return str(obj(await auth.json()).token, /^\S+$/u);
}

function registryManifest(image: string, version: string, token: string) {
  return fetch(`https://ghcr.io/v2/${image}/manifests/${version}`, {
    headers: {
      authorization: `Bearer ${token}`,
      accept:
        "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
    },
    redirect: "error",
  });
}

function digestBytes(bytes: Uint8Array) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function registryRedirect(response: Response) {
  const location = response.headers.get("location");
  if (!location) throw new Error("Registry config redirect missing");
  const target = new URL(location);
  if (
    target.protocol !== "https:" ||
    !target.hostname.endsWith(".githubusercontent.com") ||
    target.username ||
    target.password
  )
    throw new Error("Untrusted registry redirect");
  return target;
}

async function registryConfig(image: string, configDigest: string, token: string) {
  let response = await fetch(`https://ghcr.io/v2/${image}/blobs/${configDigest}`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "manual",
  });
  if ([301, 302, 303, 307, 308].includes(response.status))
    response = await fetch(registryRedirect(response), { redirect: "error" });
  if (!response.ok) throw new Error("Registry image config unavailable");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (digestBytes(bytes) !== configDigest) throw new Error("Registry image config digest mismatch");
  return obj(JSON.parse(Buffer.from(bytes).toString("utf8")));
}

function assertImageIdentity(configData: EvidenceObject, { repo, landing, version }: Evidence) {
  const labels = obj(obj(configData.config).Labels);
  if (
    configData.os !== "linux" ||
    configData.architecture !== "amd64" ||
    labels["org.opencontainers.image.source"] !== `https://github.com/${repo}` ||
    labels["org.opencontainers.image.revision"] !== landing ||
    labels["org.opencontainers.image.version"] !== version.slice(1)
  )
    throw new Error("Registry image identity mismatch");
}

export async function verifiedImageDigest(e: Evidence) {
  const image = e.repo.toLowerCase();
  const token = await registryToken(image);
  const manifest = await registryManifest(image, e.version, token);
  if (!manifest.ok) throw new Error("Registry manifest unavailable");
  const bytes = new Uint8Array(await manifest.arrayBuffer());
  const hash = digestBytes(bytes);
  if (manifest.headers.get("docker-content-digest") !== hash)
    throw new Error("Registry digest header mismatch");

  const retained = await registryManifest(image, `sha-${e.landing}`, token);
  if (!retained.ok) throw new Error("Retained candidate image unavailable");
  const retainedBytes = new Uint8Array(await retained.arrayBuffer());
  if (digestBytes(retainedBytes) !== hash || retained.headers.get("docker-content-digest") !== hash)
    throw new Error("Retained candidate digest mismatch");

  const configDigest = str(
    obj(obj(JSON.parse(Buffer.from(bytes).toString("utf8"))).config).digest,
    digest,
  );
  const config = await registryConfig(image, configDigest, token);
  assertImageIdentity(config, e);
  return hash;
}

async function main() {
  const repo = str(process.env.GITHUB_REPOSITORY, repository);
  const candidate = str(process.env.PROVIDER_SHA, sha);
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("Read token is required");
  const get: Get = async (path) => {
    const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
      redirect: "error",
    });
    if (!response.ok) throw new Error(`GitHub evidence request failed (${response.status})`);
    return response.json() as Promise<unknown>;
  };
  const evidence: unknown = JSON.parse(
    await readFile(process.env.REHEARSAL_EVIDENCE ?? "", "utf8"),
  );
  const parsed = parseEvidence(evidence, repo, candidate);
  const hash = await verifiedImageDigest(parsed);
  await verifyEvidence(evidence, repo, candidate, get, hash);
  console.log(
    "GitHub and current image digest verified; historical observations are operator-attested.",
  );
}
if (import.meta.main)
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Rehearsal verification failed");
    process.exitCode = 1;
  });
