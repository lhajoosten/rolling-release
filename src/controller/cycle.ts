import type { VersionDirectories } from "../release/version-paths.ts";
import { releaseEventNumber } from "./event.ts";
import { gitEnvironment } from "../git.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { planRelease, type Change } from "../release/core.ts";
import { planVersionFiles } from "../release/version-files.ts";
import { readChanges, releaseMembers } from "./history.ts";
import { type Remote, object, sha } from "./remote.ts";
import { ancestor, blob, changedPaths, compareStableTags, git, stableHistory } from "./local.ts";
import { createReview, serializeReview } from "./review.ts";
import { reviewFunctions } from "./producer.ts";
import { readReleaseConfig } from "./config.ts";
import { mergedPushPull } from "./push.ts";
import { publishImage } from "../registry/publish.ts";

const branch = "release/next";
const recordPath = ".rolling-release/review.json";
const title = (version: string) => "chore(release): prepare v" + version;

function changelogParts(previous: string | null) {
  if (!previous) return { prefix: "# Changelog\n\n", suffix: "" };
  const heading = previous.search(/^## /mu);
  if (heading >= 0)
    return { prefix: previous.slice(0, heading), suffix: "\n" + previous.slice(heading) };
  return {
    prefix: previous + (previous.endsWith("\n\n") ? "" : previous.endsWith("\n") ? "\n" : "\n\n"),
    suffix: "",
  };
}

export function prependRelease(previous: string | null, section: string) {
  const { prefix, suffix } = changelogParts(previous);
  return prefix + section + suffix;
}

async function checkedOut<T>(
  root: string,
  source: string,
  read: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "rolling-release-"));
  try {
    await git(
      root,
      "-c",
      "core.hooksPath=/dev/null",
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      "--",
      root,
      dir,
    );
    await git(
      dir,
      "-c",
      "core.hooksPath=/dev/null",
      "checkout",
      "--quiet",
      "--detach",
      sha(source),
    );
    return await read(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function generated(
  { root, source, previousVersion }: Pick<ProposalContext, "root" | "source" | "previousVersion">,
  { version, markdown }: ReleasePlan,
  directories: VersionDirectories | undefined,
  versionsFor = planVersionFiles,
) {
  const versions = await checkedOut(root, source, (dir) =>
    versionsFor(dir, previousVersion, version, directories),
  );
  const files = new Map(versions);
  files.set("CHANGELOG.md", prependRelease(await blob(root, source, "CHANGELOG.md"), markdown));
  return files;
}
function captured(value: unknown): Change[] {
  if (!Array.isArray(value)) throw new Error("Missing captured PRs");
  return value.map((raw) => {
    const row = object(raw);
    if (
      typeof row.number !== "number" ||
      typeof row.title !== "string" ||
      (row.author !== null && typeof row.author !== "string") ||
      (row.requiredAction !== null && typeof row.requiredAction !== "string")
    )
      throw new Error("Invalid captured PR metadata");
    return {
      number: row.number,
      title: row.title,
      author: row.author,
      requiredAction: row.requiredAction,
    };
  });
}
export async function boundary(root: string, source: string, reviewedStart?: string) {
  const prior = (await stableHistory(root, source)).at(-1);
  const baseline = prior?.commit ?? sha(reviewedStart);
  if (!(await ancestor(root, baseline, source)))
    throw new Error("Reviewed release boundary must be an ancestor of the source");
  return { baseline, previousVersion: prior?.version ?? null };
}

interface ReviewedHead {
  root: string;
  head: string;
  source: string;
  repository: string;
  baseline: string;
  previousVersion: string | null;
  changes: Change[];
  record: Record<string, unknown>;
}

function validateReviewedImage(reviewedImage: unknown, repository: string) {
  if (reviewedImage !== undefined && reviewedImage !== false)
    throw new Error("Invalid reviewed image publication setting");
  if (
    reviewedImage === false &&
    (repository.toLowerCase() === "lhajoosten/rolling-release" ||
      process.env.GITHUB_REPOSITORY_ID === "1449550207")
  )
    throw new Error("The provider must publish its release image");
}

// The first parent of every bot-generated head contains the source used for its plan.
async function verifyHead(root: string, remote: Remote, head: string, existingNotes?: unknown) {
  const source = sha((await git(root, "rev-parse", sha(head) + "^1")).trim());
  const text = await blob(root, head, recordPath);
  if (!text) throw new Error("Missing reviewed release inputs");
  const record = object(JSON.parse(text));
  validateReviewedImage(record.publishImage, remote.repository);
  const { baseline, previousVersion } = await boundary(root, source, sha(record.baseline));
  const changes = captured(record.changes);
  if (!(await remote.verifiedAppCommit(head)))
    throw new Error("Release proposal head was not committed by the trusted App");
  const numbers = await releaseMembers(root, remote.repository, baseline, source);
  if (JSON.stringify(numbers) !== JSON.stringify(changes.map((change) => change.number)))
    throw new Error("Reviewed membership differs from verified Git landings");
  const evidence = {
    root,
    head,
    source,
    repository: remote.repository,
    baseline,
    previousVersion,
    changes,
    record,
  };
  if (typeof existingNotes === "string") return readHistoricalHead(evidence, existingNotes);
  return replayReviewedHead(evidence);
}

function isReviewedFilePath(path: string) {
  return (
    /^(?:(?:[^/\\\0]+\/)*(?:package\.json|Cargo\.toml|pyproject\.toml|Cargo\.lock|package-lock\.json|npm-shrinkwrap\.json|uv\.lock|poetry\.lock|bun\.lock|pnpm-lock\.yaml)|CHANGELOG\.md)$/u.test(
      path,
    ) &&
    !path.split("/").some((part) => part === "." || part === ".." || part.toLowerCase() === ".git")
  );
}

function readReviewedFile(value: unknown) {
  const { path, sha256 } = object(value);
  if (
    typeof path !== "string" ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(sha256) ||
    !isReviewedFilePath(path)
  )
    throw new Error("Invalid reviewed file metadata");
  return { path, sha256 };
}

function readHistoricalIdentity(evidence: ReviewedHead) {
  const { record, repository, source, baseline, previousVersion } = evidence;
  if (
    record.schema !== 1 ||
    record.repository !== repository ||
    record.branch !== "main" ||
    record.source !== source ||
    record.baseline !== baseline ||
    record.previousVersion !== previousVersion
  )
    throw new Error("Invalid reviewed proposal identity");
  if (
    typeof record.version !== "string" ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(record.version) ||
    !Array.isArray(record.files)
  )
    throw new Error("Invalid reviewed proposal identity");
  return { version: record.version, files: record.files.map(readReviewedFile) };
}

async function verifyHistoricalTree(
  { root, head, source }: ReviewedHead,
  files: ReturnType<typeof readReviewedFile>[],
) {
  const actual = (await changedPaths(root, source, head)).toSorted();
  const expected = [recordPath, ...files.map((file) => file.path)].toSorted();
  if (JSON.stringify(actual) !== JSON.stringify(expected) || !expected.includes("CHANGELOG.md"))
    throw new Error("Reviewed file set changed");
  for (const file of files) {
    const content = await blob(root, head, file.path);
    if (
      content === null ||
      createHash("sha256").update(content).digest("hex") !== file.sha256 ||
      !(await git(root, "ls-tree", head, "--", file.path)).startsWith("100644 blob ")
    )
      throw new Error("Reviewed file changed: " + file.path);
  }
}

// Refresh and historical recognition inspect the signed tree without reauthorizing it.
async function readHistoricalHead(evidence: ReviewedHead, notes: string) {
  const { root, head, source, repository, baseline, previousVersion, changes, record } = evidence;
  const { version, files } = readHistoricalIdentity(evidence);
  await verifyHistoricalTree(evidence, files);
  if (
    !notes.startsWith("## v" + version + "\n") ||
    (await blob(root, head, "CHANGELOG.md")) !==
      prependRelease(await blob(root, source, "CHANGELOG.md"), notes)
  )
    throw new Error("Proposal text differs from its generated head");
  return {
    schema: 1 as const,
    producer: sha(record.producer),
    ...(record.publishImage === false ? { publishImage: false as const } : {}),
    repository,
    branch: "main",
    baseline,
    source,
    previousVersion,
    changes,
    version,
    markdown: notes,
    files,
  };
}

async function replayReviewedHead(evidence: ReviewedHead) {
  const { root, head, source, repository, baseline, previousVersion, changes, record } = evidence;
  if (
    process.env.ROLLING_RELEASE_REVIEW_HEAD &&
    sha(process.env.ROLLING_RELEASE_REVIEW_HEAD) !== head
  )
    throw new Error("Release PR head changed after producer selection");
  const runtime = await reviewFunctions(sha(record.producer));
  const { targetMajor, versionDirectories } = await readReleaseConfig(root, source);
  const plan = runtime.planRelease({ repository, previousVersion, changes, targetMajor });
  if (plan.kind !== "release") throw new Error("Pending changes cannot authorize publication");
  const files = await generated(evidence, plan, versionDirectories, runtime.planVersionFiles);
  const review = runtime.verifyReview(record, {
    targetMajor,
    producer: sha(record.producer),
    ...(record.publishImage === false ? { publishImage: false as const } : {}),
    repository,
    branch: "main",
    baseline,
    source,
    previousVersion,
    changes,
    files,
  });
  files.set(recordPath, runtime.serializeReview(review));
  await verifyGeneratedTree(root, source, head, files);
  return review;
}

export async function verifyGeneratedTree(
  root: string,
  source: string,
  head: string,
  files: ReadonlyMap<string, string | Uint8Array>,
) {
  const changed = await changedPaths(root, source, head);
  if (changed.length !== files.size || changed.some((path) => !files.has(path)))
    throw new Error("Unexpected generated file set on the proposal");
  const algorithm = source.length === 64 ? "sha256" : "sha1";
  for (const [path, bytes] of files) {
    const data = Buffer.from(bytes);
    const id = createHash(algorithm)
      .update("blob " + data.length + "\0")
      .update(data)
      .digest("hex");
    const entry = await git(root, "ls-tree", "-z", head, "--", path);
    if (entry !== "100644 blob " + id + "\t" + path + "\0")
      throw new Error("Changed reviewed file: " + path);
  }
}
// Recover the generated section from the signed tree, then validate it with verifyHead.
async function headNotes(root: string, head: string) {
  const source = sha((await git(root, "rev-parse", head + "^1")).trim());
  const previous = await blob(root, source, "CHANGELOG.md");
  const current = await blob(root, head, "CHANGELOG.md");
  if (current === null) throw new Error("Missing generated changelog");
  const { prefix, suffix } = changelogParts(previous);
  if (
    !current.startsWith(prefix) ||
    !current.endsWith(suffix) ||
    current.length < prefix.length + suffix.length
  )
    throw new Error("Proposal text differs from its generated head");
  return current.slice(prefix.length, current.length - suffix.length);
}
export async function ensureProposalHead(
  root: string,
  remote: Remote,
  pull: Record<string, unknown>,
) {
  const head = sha(object(pull.head).sha);
  try {
    await git(root, "cat-file", "-e", head + "^{commit}");
    return head;
  } catch {
    if (typeof pull.number !== "number" || !Number.isSafeInteger(pull.number) || pull.number <= 0)
      throw new Error("Invalid PR identity");
    const auth = Buffer.from("x-access-token:" + (process.env.GITHUB_TOKEN ?? "")).toString(
      "base64",
    );
    await promisify(execFile)(
      "git",
      [
        "-C",
        root,
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "https://github.com/" + remote.repository + ".git",
        "refs/pull/" + pull.number + "/head",
      ],
      {
        env: {
          ...gitEnvironment(),
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
          GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic " + auth,
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
    await git(root, "cat-file", "-e", head + "^{commit}");
    return head;
  }
}
function validProposalText(
  pull: Record<string, unknown>,
  review: Awaited<ReturnType<typeof verifyHead>>,
) {
  return pull.title === title(review.version) && pull.body === review.markdown;
}

export async function verifyLandingTree(
  root: string,
  landing: string,
  head: string,
  source: string,
) {
  const parents = (await git(root, "show", "-s", "--format=%P", landing)).trim().split(" ");
  return (
    parents[0] === source &&
    parents.length <= 2 &&
    (parents.length !== 2 || parents[1] === head) &&
    (await git(root, "rev-parse", landing + "^{tree}")) ===
      (await git(root, "rev-parse", head + "^{tree}"))
  );
}

export async function checkProposal(root: string, remote: Remote) {
  const event = object(JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH ?? "", "utf8")));
  const number = object(event.pull_request).number;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0)
    throw new Error("Invalid PR event");
  const pull = object(await remote.request("pulls/" + number));
  if (!remote.owned(pull, branch) || pull.state !== "open")
    throw new Error("Expected an open bot-owned release proposal");
  const head = await ensureProposalHead(root, remote, pull);
  const review = await verifyHead(root, remote, head);
  if (
    review.source !== (await remote.ref("heads/main")) ||
    head !== (await remote.ref("heads/" + branch)) ||
    !validProposalText(pull, review)
  )
    throw new Error("Proposal is stale or differs from reviewed files");
}
export async function verifyBackfillCommit(remote: Remote, head: string) {
  if (!(await remote.verifiedAppCommit(head))) throw new Error("Unverified backfill commit");
}
export async function verifyBackfillLanding(
  root: string,
  remote: Remote,
  pull: Record<string, unknown>,
) {
  if (
    !remote.owned(pull, "release/changelog-backfill") ||
    pull.merged !== true ||
    pull.state !== "closed"
  )
    throw new Error("Expected a merged backfill PR from the configured App");
  const head = await ensureProposalHead(root, remote, pull),
    landing = sha(pull.merge_commit_sha);
  await verifyBackfillCommit(remote, head);
  const main = await remote.ref("heads/main");
  if (
    !main ||
    !(await ancestor(root, landing, main)) ||
    !(await git(root, "ls-tree", head, "--", "CHANGELOG.md")).startsWith("100644 blob ")
  )
    throw new Error("Unverified backfill commit");
  const source = sha((await git(root, "rev-parse", head + "^1")).trim());
  if (
    !(await verifyLandingTree(root, landing, head, source)) ||
    (await git(root, "diff", "--name-only", "-z", source, head)) !== "CHANGELOG.md\0"
  )
    throw new Error("Backfill landing must contain only the reviewed CHANGELOG.md");
  return landing;
}
async function reviewedLanding(
  root: string,
  remote: Remote,
  pull: Record<string, unknown>,
  historical = false,
) {
  if (!remote.owned(pull, branch) || pull.merged !== true || pull.state !== "closed")
    throw new Error("Expected a merged release proposal from the configured App");
  const head = await ensureProposalHead(root, remote, pull),
    landing = sha(pull.merge_commit_sha);
  const review = await verifyHead(root, remote, head, historical ? pull.body : undefined);
  if (
    pull.title !== title(review.version) ||
    !(await verifyLandingTree(root, landing, head, review.source))
  )
    throw new Error("Release landing differs from the reviewed source, head or tree");
  return { review, landing };
}

export async function verifyLanded(
  root: string,
  remote: Remote,
  pull: Record<string, unknown>,
  historical = false,
) {
  const { review, landing } = await reviewedLanding(root, remote, pull, historical);
  const main = await remote.ref("heads/main");
  if (!main || !(await ancestor(root, landing, main))) throw new Error("Landing is outside main");
  return { review, landing };
}

async function eventPull(remote: Remote) {
  const event = object(JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH ?? "", "utf8")));
  if (process.env.GITHUB_EVENT_NAME === "push") {
    const pull = await mergedPushPull(remote, event);
    if (!pull) throw new Error("Expected a merged PR for the push landing");
    return pull;
  }
  const number = releaseEventNumber(event);
  const pull = object(await remote.request("pulls/" + number));
  if (
    pull.number !== number ||
    pull.merged !== true ||
    object(pull.base).ref !== "main" ||
    object(object(pull.base).repo).full_name !== remote.repository
  )
    throw new Error("Expected a merged PR into main");
  return pull;
}
async function shouldPlanProposal(
  root: string,
  remote: Remote,
  preview: boolean,
  afterPublish: boolean,
) {
  if (preview) return true;
  const pull = await eventPull(remote);
  if (!remote.owned(pull, branch)) {
    if (afterPublish) throw new Error("A post-publication refresh needs its merged release PR");
    return true;
  }
  const { review, landing } = await verifyLanded(root, remote, pull, true);
  if (!afterPublish) return false;
  const tag = "v" + review.version;
  if ((await remote.tag(tag)) !== landing) throw new Error("Release has not been promoted");
  matchingRelease(await remote.request("releases/tags/" + tag), tag, review.markdown);
  return true;
}

async function verifyRecoveryReleases(remote: Remote, tag: string, release: unknown) {
  const manual = await remote.optional("releases/tags/" + tag);
  if (!manual || object(release).immutable !== true || object(manual).immutable !== true)
    throw new Error("History recovery requires two published immutable releases");
  const data = object(manual);
  if (
    data.tag_name !== tag ||
    data.name !== tag ||
    data.draft !== false ||
    data.prerelease !== false
  )
    throw new Error("Conflicting history recovery release");
}

// Only the previous proposal may belong to a superseded history. Never use
// this exception to authorize promotion, publication or a release retry.
async function verifyRecovery(
  context: ProposalContext,
  closed: Record<string, unknown>,
  { landing, review }: Awaited<ReturnType<typeof reviewedLanding>>,
  release: unknown,
  pin: string,
) {
  const { root, remote, previousVersion, baseline, source } = context;
  const tag = "v" + previousVersion;
  if (
    !previousVersion ||
    pin !== [closed.number, landing, tag, baseline].join(":") ||
    (await ancestor(root, landing, source)) ||
    !(await ancestor(root, baseline, source))
  )
    throw new Error(
      "History recovery does not match the previous proposal and current stable boundary",
    );

  if (compareStableTags(tag, "v" + review.version) <= 0)
    throw new Error("History recovery requires a newer stable version");

  await verifyRecoveryReleases(remote, tag, release);

  const parents = (await git(root, "show", "-s", "--format=%P", baseline)).trim();
  if (
    !parents ||
    parents.includes(" ") ||
    (await git(root, "rev-parse", sha(parents) + "^{tree}")) !==
      (await git(root, "rev-parse", landing + "^{tree}"))
  )
    throw new Error("History recovery must directly follow the original release tree");
}

async function verifyPreviousProposal(context: ProposalContext, pin: string) {
  const { root, remote } = context;
  const closed = await remote.lastClosed(branch);
  if (!closed) {
    if (pin) throw new Error("Missing history recovery proposal");
    return null;
  }
  const previous = pin
    ? await reviewedLanding(root, remote, closed, true)
    : await verifyLanded(root, remote, closed, true);
  const { review, landing } = previous;
  const tag = "v" + review.version;
  if ((await remote.tag(tag)) !== landing)
    throw new Error("Previous release still awaits promotion");
  const release = await remote.optional("releases/tags/" + tag);
  if (release === null) throw new Error("Previous release still awaits publication");
  matchingRelease(release, tag, review.markdown);
  if (pin) await verifyRecovery(context, closed, previous, release, pin);
  return sha(object(closed.head).sha);
}

function imagePublicationSetting(
  remote: Remote,
  config: Awaited<ReturnType<typeof readReleaseConfig>>,
) {
  const imageSetting =
    process.env.ROLLING_RELEASE_IMAGE_ENABLED || String(config.publishImage ?? true);
  if (imageSetting !== "true" && imageSetting !== "false")
    throw new Error("ROLLING_RELEASE_IMAGE_ENABLED must be true or false");
  if (
    imageSetting === "false" &&
    (remote.repository.toLowerCase() === "lhajoosten/rolling-release" ||
      process.env.GITHUB_REPOSITORY_ID === "1449550207")
  )
    throw new Error("The provider must publish its release image");
  return imageSetting;
}

type ExistingProposal = NonNullable<Awaited<ReturnType<Remote["openProposal"]>>>;
type ProposalContext = {
  targetMajor: number | undefined;
  directories: VersionDirectories | undefined;
  root: string;
  remote: Remote;
  preview: boolean;
  source: string;
  baseline: string;
  previousVersion: string | null;
};
async function readExistingProposal(context: ProposalContext, pr: ExistingProposal) {
  const { root, remote, preview, source, baseline, previousVersion } = context;
  await ensureProposalHead(root, remote, pr.pull);
  const old = await verifyHead(root, remote, pr.head, await headNotes(root, pr.head));
  if (pr.body === old.markdown && pr.title === title(old.version)) return old;
  const parents = (await git(root, "show", "-s", "--format=%P", pr.head)).trim().split(" ");
  if (parents.length !== 2)
    throw new Error("Proposal text differs from its generated head; review before retrying");
  const previous = await verifyHead(root, remote, sha(parents[1]), pr.body);
  if (pr.title !== title(previous.version) || pr.body !== previous.markdown)
    throw new Error("Proposal text differs from its generated head; review before retrying");
  if (!preview) {
    await remote.updateProposalText({
      source,
      branch,
      head: pr.head,
      number: pr.number,
      expectedTitle: pr.title,
      expectedBody: pr.body,
      title: title(old.version),
      body: old.markdown,
      recheck: async () => {
        if (previousVersion && (await remote.tag("v" + previousVersion)) !== baseline)
          throw new Error("Baseline moved");
      },
    });
    pr.title = title(old.version);
    pr.body = old.markdown;
  }
  return old;
}

// A second interruption can leave several fast-forward updates without a PR.
// Follow only verified proposal parents back to creation or the last published head.
async function interruptedProposal(
  context: ProposalContext,
  head: string | null,
  published: string | null,
) {
  const { root, remote, baseline, previousVersion } = context;
  let source = context.source;
  let latest = null;
  while (head && head !== published) {
    const review = await verifyHead(root, remote, head);
    if (
      review.baseline !== baseline ||
      review.previousVersion !== previousVersion ||
      !(await ancestor(root, review.source, source))
    )
      throw new Error("Interrupted proposal is outside the current release range");
    const parents = (await git(root, "show", "-s", "--format=%P", head)).trim().split(" ");
    if (parents.length > 2) throw new Error("Unexpected proposal parents");
    latest ??= review;
    source = review.source;
    head = parents[1] ?? null;
  }
  return latest;
}

async function verifyProposalLineage(root: string, published: string | null, head: string | null) {
  if (!head || !published || !(await ancestor(root, published, head)))
    throw new Error("History recovery requires the protected proposal lineage");
}

async function openCurrentProposal(context: ProposalContext) {
  const { root, remote } = context;
  const pr = await remote.openProposal(branch);
  const head = await remote.ref("heads/" + branch);
  if (pr && pr.head !== head) throw new Error("Release proposal head changed");
  const pin = process.env.ROLLING_RELEASE_RECOVERY ?? "";
  if (pr && !pin) return { pr, head, published: null, interrupted: null };
  const published = await verifyPreviousProposal(context, pin);
  if (pin) await verifyProposalLineage(root, published, head);
  const interrupted = await interruptedProposal(context, head, published);
  return { pr, head, published, interrupted: pr ? null : interrupted };
}

type ProposalState = Awaited<ReturnType<typeof openCurrentProposal>>;

async function syncProposal(
  context: ProposalContext,
  { pr, head, published, interrupted }: ProposalState,
  record: ReturnType<typeof createReview>,
  files: ReadonlyMap<string, string | Uint8Array>,
) {
  const { remote, source, previousVersion, baseline } = context;
  const old = pr ? await readExistingProposal(context, pr) : interrupted;
  if (context.preview) return;
  const recheck = async () => {
    if (previousVersion && (await remote.tag("v" + previousVersion)) !== baseline)
      throw new Error("Baseline moved");
    if (!pr) {
      const closed = await remote.lastClosed(branch);
      if ((closed ? object(closed.head).sha : null) !== published)
        throw new Error("Previous release proposal changed");
    }
  };
  const proposal = { source, branch, title: title(record.version), body: record.markdown, recheck };
  if (JSON.stringify(old) === JSON.stringify(record)) {
    if (!pr && head) await remote.createProposalPull(proposal, head);
    return;
  }
  await recheck();
  await remote.writeProposal({
    ...proposal,
    previous: head,
    number: pr?.number ?? null,
    files,
    expectedBody: pr?.body,
    expectedTitle: pr?.title,
  });
}

type ReleasePlan = Extract<ReturnType<typeof planRelease>, { kind: "release" }>;
async function writePlannedProposal(
  context: ProposalContext,
  plan: ReleasePlan,
  changes: readonly Change[],
  imageSetting: string,
  state: ProposalState,
) {
  const { remote, source, baseline, previousVersion } = context;
  const files = await generated(context, plan, context.directories);
  const record = createReview({
    targetMajor: context.targetMajor,
    ...(imageSetting === "false" ? { publishImage: false as const } : {}),
    producer: sha(process.env.ROLLING_RELEASE_PRODUCER_SHA),
    repository: remote.repository,
    branch: "main",
    baseline,
    source,
    previousVersion,
    changes,
    files,
  });
  files.set(recordPath, serializeReview(record));
  console.log(
    JSON.stringify({
      version: plan.version,
      changes,
      markdown: plan.markdown,
      publishImage: record.publishImage !== false,
      files: record.files,
    }),
  );
  await syncProposal(context, state, record, files);
}

export async function propose(
  root: string,
  remote: Remote,
  preview: boolean,
  afterPublish = false,
) {
  if (!(await shouldPlanProposal(root, remote, preview, afterPublish))) return;
  const source = sha((await git(root, "rev-parse", "HEAD")).trim());
  if ((await remote.ref("heads/main")) !== source)
    throw new Error("Main advanced before planning; retry");
  const config = await readReleaseConfig(root, source);
  const { baseline, previousVersion } = await boundary(
    root,
    source,
    process.env.ROLLING_RELEASE_START_SHA || config.startSha,
  );
  if (previousVersion && (await remote.tag("v" + previousVersion)) !== baseline)
    throw new Error("Baseline tag changed");
  const changes = await readChanges(root, remote.repository, baseline, source);
  const plan = planRelease({
    repository: remote.repository,
    previousVersion,
    changes,
    targetMajor: config.targetMajor,
  });
  const context = {
    root,
    remote,
    preview,
    source,
    baseline,
    previousVersion,
    directories: config.versionDirectories,
    targetMajor: config.targetMajor,
  };
  const state = await openCurrentProposal(context);
  if (plan.kind === "pending") {
    if (state.pr || state.interrupted)
      throw new Error("Pending changes cannot authorize the existing release proposal");
    console.log(JSON.stringify({ kind: "pending", changes }));
    return;
  }
  const imageSetting = imagePublicationSetting(remote, config);
  await writePlannedProposal(context, plan, changes, imageSetting, state);
}
function matchingRelease(raw: unknown, tag: string, markdown: string) {
  const data = object(raw);
  if (
    data.tag_name !== tag ||
    data.name !== tag ||
    typeof data.body !== "string" ||
    data.body.replaceAll("\r\n", "\n") !== markdown ||
    data.prerelease !== false ||
    data.draft !== false
  )
    throw new Error("Conflicting GitHub Release " + tag);
}
type FinalizeContext = {
  root: string;
  remote: Remote;
  review: Awaited<ReturnType<typeof verifyLanded>>["review"];
  landing: string;
  tag: string;
  recheck: () => Promise<void>;
};
async function promoteRelease(context: FinalizeContext, target: string | null) {
  const { root, remote, review, landing, tag, recheck } = context;
  if (target) return;
  if (process.env.ROLLING_RELEASE_RETRY_PR)
    throw new Error("Manual publication retry requires the existing release tag " + tag);
  const again = await verifyLanded(root, remote, await eventPull(remote));
  if (again.landing !== landing || again.review.source !== review.source)
    throw new Error("Release changed before tagging");
  await recheck();
  await remote.request("git/refs", "POST", { ref: "refs/tags/" + tag, sha: landing });
  if ((await remote.tag(tag)) !== landing) throw new Error("Tag creation was not confirmed");
}

async function publishRelease(context: FinalizeContext, target: string | null) {
  const { root, remote, review, landing, tag, recheck } = context;
  if (target !== landing) throw new Error("Promotion has not created " + tag);
  const path = "releases/tags/" + tag;
  const existing = await remote.optional(path);
  if (existing !== null) matchingRelease(existing, tag, review.markdown);
  if (review.publishImage !== false)
    await checkedOut(root, landing, (dir) =>
      publishImage(dir, remote.repository, tag, landing, async () => {
        await recheck();
        if ((await remote.tag(tag)) !== landing)
          throw new Error("Release tag changed before image publication");
      }),
    );
  if ((await remote.tag(tag)) !== landing)
    throw new Error("Tag changed before GitHub Release publication");
  const latest = await remote.optional(path);
  if (latest !== null) {
    matchingRelease(latest, tag, review.markdown);
    return;
  }
  await recheck();
  if ((await remote.tag(tag)) !== landing) throw new Error("Release tag moved before publication");
  matchingRelease(
    await remote.request("releases", "POST", {
      tag_name: tag,
      target_commitish: landing,
      name: tag,
      body: review.markdown,
      draft: false,
      prerelease: false,
    }),
    tag,
    review.markdown,
  );
  matchingRelease(await remote.request(path), tag, review.markdown);
}

export async function finalize(root: string, remote: Remote, mode: "promote" | "publish") {
  const pull = await eventPull(remote);
  if (object(pull.head).ref !== branch) {
    if (process.env.ROLLING_RELEASE_RETRY_PR)
      throw new Error("Expected a merged release proposal from the configured App");
    return;
  }
  const { review, landing } = await verifyLanded(root, remote, pull);
  const tag = "v" + review.version;
  const recheck = async () => {
    const main = await remote.ref("heads/main");
    if (!main || !(await ancestor(root, landing, main)))
      throw new Error("Release landing left main");
    if (
      review.previousVersion &&
      (await remote.tag("v" + review.previousVersion)) !== review.baseline
    )
      throw new Error("Release baseline tag changed");
  };
  await recheck();
  const target = await remote.tag(tag);
  if (target && target !== landing) throw new Error("Conflicting tag " + tag);
  const context = { root, remote, review, landing, tag, recheck };
  if (mode === "promote") return promoteRelease(context, target);
  await publishRelease(context, target);
}
