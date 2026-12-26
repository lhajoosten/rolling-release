import { requireSourceJob, verifySourceJobRepository } from "./job-context.ts";
import { preparePilotCommit } from "./proposal.ts";
import { git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { planFromSource, sourceRefs, sourcePullNumbers, verifySourceLanding } from "./lifecycle.ts";
import {
  mergedPull,
  pilotRepository,
  sourceNumber,
  sourceObject,
  sourceRelease,
} from "./remote.ts";

type Inspected = Awaited<ReturnType<typeof verifySourceLanding>>;
type Publication = {
  approvedHead: string;
  eventHead: string;
  recoveryLanding?: string;
  reread: () => Promise<Inspected>;
  tag: (version: string, landing: string) => Promise<void>;
  create: (version: string, notes: string) => Promise<void>;
};

export async function publishReviewedSourcePilot(input: Publication) {
  const validate = (review: Inspected) => {
    if (
      review.head !== input.approvedHead ||
      review.branch !== "release/pilot-" + review.review.source ||
      review.image !== "disabled" ||
      review.release === "matching-draft"
    )
      throw new Error(
        "Source pilot release lacks an approved exact head or has conflicting outputs",
      );
  };
  const first = await input.reread();
  validate(first);
  const tag = "v" + first.review.version;
  const verify = async () => {
    const next = await input.reread();
    validate(next);
    if (
      next.landing !== first.landing ||
      next.review.markdown !== first.review.markdown ||
      next.review.version !== first.review.version
    )
      throw new Error("Source pilot release changed during publication");
    return next;
  };
  if (first.tag === "missing") {
    if (first.landing !== input.eventHead && first.landing !== input.recoveryLanding)
      throw new Error("Only the protected landing event can create the pilot tag");
    await input.tag(tag, first.landing);
  }
  const tagged = await verify();
  if (tagged.tag !== "matching") throw new Error("Source exact landing tag was not confirmed");
  if (tagged.release !== "matching-published") {
    await input.create(tag, tagged.review.markdown);
    const result = await verify();
    if (result.tag !== "matching" || result.release !== "matching-published")
      throw new Error("Source release publication was not confirmed");
  }
  return {
    kind: "published",
    tag,
    landing: first.landing,
    reused: tagged.release === "matching-published",
  };
}

export function requireSourceApproval(data: unknown, head: string) {
  const checks = sourceObject(data);
  const rules = sourceObject(checks.rules);
  const reviews = sourceObject(checks.reviews);
  if (
    checks.base !== "main" ||
    checks.headSha !== head ||
    rules.requirePull !== true ||
    rules.requireUpToDate !== true ||
    rules.requireLinearHistory !== true ||
    rules.dismissStaleApprovals !== true ||
    typeof rules.requiredApprovals !== "number" ||
    !Number.isSafeInteger(rules.requiredApprovals) ||
    rules.requiredApprovals < 1 ||
    typeof reviews.approvals !== "number" ||
    !Number.isSafeInteger(reviews.approvals) ||
    reviews.approvals < rules.requiredApprovals ||
    reviews.needed !== rules.requiredApprovals ||
    reviews.stale !== 0 ||
    !Array.isArray(reviews.changesRequestedBy) ||
    reviews.changesRequestedBy.length !== 0
  )
    throw new Error("Source has no verified human approval on the exact pilot proposal head");
}

const pilotRecovery = {
  proposal: 8,
  approvedHead: "3dc9bc92e2b12ebd09688515f84bbcc32989f0ef",
  landing: "5bdc1ecfeb014c0adff8b866625abab33898cf7f",
  producer: "63e337682d10070e8a805f00237ed35d053ec30a",
  pulls: "1,6,7",
  run: "d67fe80d-8f2e-95ce-0337-67580ff63678",
};

export async function publishSourceFromProtectedJob(
  root: string,
  env: NodeJS.ProcessEnv,
  inspectOnly = false,
) {
  const job = requireSourceJob(env, (await git(root, "rev-parse", "HEAD")).trim());
  const eventHead = sha(env.TANSTACK_SOURCE_SHA);
  const { landing, approvedHead, producer, proposal, pulls } = inspectOnly
    ? pilotRecovery
    : {
        landing: sha(env.ROLLING_RELEASE_SOURCE_LANDING),
        approvedHead: sha(env.ROLLING_RELEASE_SOURCE_APPROVED_HEAD),
        producer: sha(env.ROLLING_RELEASE_PRODUCER_SHA),
        proposal: sourceNumber(env.ROLLING_RELEASE_SOURCE_PROPOSAL),
        pulls: env.ROLLING_RELEASE_SOURCE_PULLS ?? "",
      };
  const request = job.read;
  verifySourceJobRepository(await request(""));
  const nativeGit = job.origin + "/@" + pilotRepository + ".git";
  const checkGitPush = async () => {
    const destination = (await git(root, "remote", "get-url", "--push", "--all", "origin")).trim();
    if (
      destination !== nativeGit &&
      destination !== "https://source.tanstack.com/@" + pilotRepository + ".git"
    )
      throw new Error("Source tag push requires the exact pilot remote");
  };
  const checkProtection = async () => {
    const branches = await request("/ci/rules");
    const tags = await request("/tag-rules");
    if (
      !Array.isArray(branches) ||
      !branches.some((row: unknown) => {
        const r = sourceObject(row);
        return (
          r.pattern === "main" &&
          r.requirePull === true &&
          r.requireUpToDate === true &&
          r.requireLinearHistory === true &&
          r.dismissStaleApprovals === true &&
          typeof r.requiredApprovals === "number" &&
          r.requiredApprovals >= 1
        );
      }) ||
      !Array.isArray(tags) ||
      !tags.some((row: unknown) => sourceObject(row).pattern === "v*")
    )
      throw new Error("Source pilot requires main review and stable tag protection");
  };
  const remote = {
    repository: pilotRepository,
    pull: async (number: number) =>
      mergedPull(await request(`/pulls/${sourceNumber(number)}`), number),
    release: async (tag: string) => {
      const release = await request(`/releases/tags/${encodeURIComponent(tag)}`);
      return release === null ? null : sourceRelease(release, tag);
    },
  };
  await sourceRefs(root, remote, true, nativeGit);
  await checkGitPush();
  await checkProtection();
  requireSourceApproval(await request(`/pulls/${proposal}/checks`), approvedHead);
  const landed = await remote.pull(proposal);
  if (
    landed.head !== approvedHead ||
    landed.landing !== landing ||
    landed.headRef !== "release/pilot-" + landed.parent ||
    landed.author !== "rolling-release[app]" ||
    landed.headRepository !== pilotRepository
  )
    throw new Error("Source protected job did not identify the exact approved pilot proposal");
  const numbers = sourcePullNumbers(pulls);
  const plan = await planFromSource(root, remote, producer, landed.parent, numbers);
  if (plan.kind !== "release") throw new Error("Cannot replay the approved Source proposal");
  const { head: replayed } = await preparePilotCommit(
    root,
    landed.parent,
    "chore(release): prepare v" + plan.review.version,
    plan.files,
  );
  if (replayed !== approvedHead)
    throw new Error("Recreated Source proposal commit differs from the approved head");
  // The original approved push failed before tagging. Only this one private
  // v0.1.0 landing may be promoted by a protected manual recovery.
  const retry = inspectOnly || env.ROLLING_RELEASE_SOURCE_RETRY_ONLY === "true";
  const recover = inspectOnly || env.ROLLING_RELEASE_SOURCE_RECOVER_UNTAGGED === "true";
  if (recover) {
    if (
      !retry ||
      proposal !== pilotRecovery.proposal ||
      plan.review.version !== "0.1.0" ||
      approvedHead !== pilotRecovery.approvedHead ||
      landing !== pilotRecovery.landing ||
      producer !== pilotRecovery.producer
    )
      throw new Error("Source untagged recovery is limited to the original approved pilot release");
    const original = sourceObject(await request(`/ci/runs/${pilotRecovery.run}`));
    if (
      original.trust !== "protected" ||
      original.event !== "push" ||
      original.ref !== "refs/heads/main" ||
      original.headSha !== landing ||
      original.workflow !== "rolling-release-pilot" ||
      original.conclusion !== "failure"
    )
      throw new Error("Source cannot confirm the original failed protected landing run");
  }

  const reread = async () => {
    await checkProtection();
    requireSourceApproval(await request(`/pulls/${proposal}/checks`), approvedHead);
    return verifySourceLanding(root, remote, await sourceRefs(root, remote, false, nativeGit), {
      producer,
      proposal,
      landing,
      bot: "rolling-release[app]",
      numbers,
    });
  };
  if (inspectOnly) {
    const review = await reread();
    if (
      review.head !== approvedHead ||
      review.image !== "disabled" ||
      review.release === "matching-draft"
    )
      throw new Error("Source pilot preflight found conflicting release outputs");
    return {
      kind: "preflight",
      forge: job.origin + "/api/v1",
      landing: review.landing,
      version: review.review.version,
      tag: review.tag,
      release: review.release,
    };
  }

  return publishReviewedSourcePilot({
    approvedHead,
    eventHead: retry ? "" : eventHead,
    ...(recover ? { recoveryLanding: landing } : {}),
    reread,
    tag: async (tag, target) => {
      await checkGitPush();
      await git(
        root,
        "-c",
        "http.followRedirects=false",
        "push",
        "--no-follow-tags",
        "origin",
        target + ":refs/tags/" + tag,
      ).catch(() => {
        throw new Error("Source protected tag push failed for the exact pilot remote");
      });
    },
    create: async (tag, body) => {
      await job.publish({ tag, name: tag, body, draft: false });
    },
  });
}
