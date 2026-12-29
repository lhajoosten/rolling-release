import { ancestor, blob, git } from "../../src/controller/local.ts";
import { verifyGeneratedTree } from "../../src/controller/cycle.ts";
import { requireSourceMainRule, requireSourceReleaseRules } from "../../src/source/job-context.ts";
import { sourceCheckoutOrigin, sourceRefs } from "../../src/source/lifecycle.ts";
import { publishLandedSourcePilot } from "../../src/source/publish.ts";
import { sourceRelease } from "../../src/source/remote.ts";
import { latestSourceLanding, sourceLandingPullNumbers } from "../../src/source/self-consumer.ts";
import { checkJob, identity, native, repository } from "./release-draft.mjs";

import { isLegacyProducer, producerAt } from "./consumer.mjs";
import { requireReviewState, stableBody, stableDraft, stableTitle } from "./release-envelope.mjs";

const record = ".rolling-release/review.json";
const sha = /^[0-9a-f]{40}$/;

// The release PR's stored base SHA may predate a verified refresh. Bind the
// actual squash parent to the regenerated record and the entire reviewed tree.
export function checkMerge(pr, expected, tree) {
  const { landing, tag, notes, number } = expected;
  const stable = expected.proposal === stableDraft;
  if (
    pr.number !== number ||
    pr.state !== "merged" ||
    pr.draft !== false ||
    pr.author !== "tanstack-source" ||
    pr.headRepo !== repository ||
    pr.base !== "main" ||
    pr.head !== "release/next" ||
    pr.mergeCommitSha !== landing ||
    pr.title !== (stable ? stableTitle : "chore(release): prepare " + tag) ||
    pr.body !== (stable ? stableBody : notes) ||
    !sha.test(pr.headSha) ||
    pr.headSha !== tree.sha ||
    tree.tree !== expected.tree ||
    (stable &&
      (pr.baseSha !== expected.source ||
        !Number.isSafeInteger(pr.mergedAt) ||
        pr.mergedAt < 1 ||
        typeof pr.mergedBy !== "string" ||
        !pr.mergedBy ||
        pr.mergedBy === "tanstack-source" ||
        !Array.isArray(tree.parents) ||
        ![1, 2].includes(tree.parents.length) ||
        tree.parents[0] !== expected.source))
  ) {
    throw Error("Expected the exact reviewed Source release PR");
  }
}

export async function reconstruct(root, head, landing, before, read, compute) {
  const value = async (...args) => (await git(root, ...args)).trim();
  if (
    !sha.test(landing) ||
    !sha.test(head) ||
    !(await ancestor(root, landing, head)) ||
    (await latestSourceLanding(root, head)) !== landing
  )
    throw Error("Expected latest release landing");
  const source = await value("show", "-s", "--format=%P", landing);
  if (!sha.test(source) || (before !== null && (before !== source || head !== landing))) {
    throw Error("Expected one linear release landing");
  }
  const bytes = await blob(root, landing, record);
  if (!bytes || bytes === (await blob(root, source, record)))
    throw Error("Missing new release record");
  const review = JSON.parse(bytes);
  const stable = review.proposal === stableDraft;
  if (review.proposal !== undefined && !stable)
    throw Error("Unknown Source release proposal format");
  if (
    !Array.isArray(review.changes) ||
    review.changes.length > 1000 ||
    !review.changes.every((c) => Number.isSafeInteger(c.number) && c.number > 0)
  )
    throw Error("Invalid review history");
  const producer = producerAt(root, source);
  if (isLegacyProducer(producer) === stable)
    throw Error(
      "Source proposal format does not match the protected producer pin; migrate explicitly",
    );
  const plan = await compute(
    root,
    repository,
    read,
    producer,
    source,
    review.changes.map((c) => c.number),
    stable,
  );
  if (
    plan.kind !== "release" ||
    plan.files.get(record) !== bytes ||
    !/^\d+\.\d+\.\d+$/.test(plan.review.version)
  ) {
    throw Error("The merged release record does not reproduce");
  }
  await verifyGeneratedTree(root, source, landing, plan.files);
  const tag = "v" + plan.review.version;
  const number = stable
    ? (await sourceLandingPullNumbers(new Set([landing]), read))[0]
    : await legacyReleaseNumber(value, landing, tag);
  const pr = await read("/pulls/" + number);
  if (!sha.test(pr.headSha)) throw Error("Invalid release head");
  const expected = {
    landing,
    tag,
    ...(stable ? { proposal: stableDraft, source } : {}),
    notes: plan.review.markdown,
    number,
    tree: await value("rev-parse", landing + "^{tree}"),
  };
  checkMerge(pr, expected, await read("/commits/" + pr.headSha));
  if (stable) {
    const reviews = requireReviewState(await read("/pulls/" + number + "/checks"), pr.headSha);
    if (
      reviews.approvals < reviews.required ||
      reviews.changesRequestedBy.length ||
      reviews.ownersMissing.length
    )
      throw Error("Stable Source release requires approval of the exact merged proposal head");
  }
  return expected;
}

async function legacyReleaseNumber(gitValue, landing, tag) {
  const subject = await gitValue("show", "-s", "--format=%s", landing);
  const number = Number(/\(#([1-9]\d*)\)$/.exec(subject)?.[1]);
  if (
    !Number.isSafeInteger(number) ||
    subject !== "chore(release): prepare " + tag + " (#" + number + ")"
  )
    throw Error("Missing legacy release PR identity");
  return number;
}

export function releaseState(expected, refs, raw) {
  const { tag, landing, notes } = expected;
  const ref = "refs/tags/" + tag;
  const target = refs.get(ref);
  if (refs.has(ref + "^{}") || (target && target !== landing))
    throw Error("Conflicting stable tag");
  const release = raw === null ? null : sourceRelease(raw, tag);
  if (
    release &&
    (!target ||
      release.target !== landing ||
      release.body !== notes ||
      release.name !== tag ||
      release.draft ||
      release.prerelease ||
      release.fileCount !== 0)
  ) {
    throw Error("Conflicting Source release");
  }
  return { ...expected, tagged: Boolean(target), published: Boolean(release) };
}

export async function publish(root, read, compute) {
  const head = (await git(root, "rev-parse", "HEAD")).trim();
  const env = process.env;
  const url = checkJob(env, head);
  const project = await native(url, "");
  if (
    project.id !== identity ||
    project.visibility !== "public" ||
    project.defaultBranch !== "main"
  ) {
    throw Error("Wrong publication target");
  }
  const push = env.DRAFT_EVENT === "push";
  const expected = await reconstruct(
    root,
    head,
    push ? head : env.RETRY_LANDING,
    push ? env.PUSH_BASE : null,
    read,
    compute,
  );
  const { tag, landing, notes } = expected;
  const origin = await sourceCheckoutOrigin(root, repository);
  const inspect = async () => {
    const job = { read: (path) => native(url, path) };
    await requireSourceReleaseRules(job);
    if (expected.proposal === stableDraft) await requireSourceMainRule(job, true);
    if ((await sourceCheckoutOrigin(root, repository)) !== origin) throw Error("Checkout changed");
    const refs = await sourceRefs(root, { repository }, true, origin, { tag, landing });
    if (refs.get("refs/heads/main") !== head) throw Error("Protected main moved");
    return releaseState(expected, refs, await native(url, "/releases/tags/" + tag));
  };
  return publishLandedSourcePilot(
    expected,
    inspect,
    async () => {
      if ((await inspect()).tagged) return;
      await git(
        root,
        "-c",
        "http.followRedirects=false",
        "push",
        "--no-follow-tags",
        "--recurse-submodules=no",
        "origin",
        landing + ":refs/tags/" + tag,
      ).catch(() => {
        throw Error("Tag push outcome unknown. Verify the remote tag before resuming.");
      });
    },
    async () => {
      const state = await inspect();
      if (!state.tagged) throw Error("Stable tag disappeared");
      if (!state.published)
        await native(url, "/releases", { tag, name: tag, body: notes, draft: false });
    },
  );
}
