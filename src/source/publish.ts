import { requireSourceJob, verifySourceJobRepository } from "./job-context.ts";
import { preparePilotCommit } from "./proposal.ts";
import { readReleaseConfig } from "../controller/config.ts";
import { boundary, verifyLandingTree } from "../controller/cycle.ts";
import { ancestor, blob, git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { planSource } from "./preview.ts";
import { sourceRefs } from "./lifecycle.ts";
import { pilotRepository, sourceObject, sourceRelease } from "./remote.ts";

type ReleaseState = {
  landing: string;
  tag: string;
  notes: string;
  tagged: boolean;
  published: boolean;
};

export async function publishLandedSourcePilot(
  expected: Omit<ReleaseState, "tagged" | "published">,
  inspect: () => Promise<ReleaseState>,
  tag: (version: string, landing: string) => Promise<void>,
  create: (version: string, notes: string) => Promise<void>,
) {
  const read = async () => {
    const state = await inspect();
    if (
      state.landing !== expected.landing ||
      state.tag !== expected.tag ||
      state.notes !== expected.notes ||
      (state.published && !state.tagged)
    )
      throw new Error("Source publication does not match the exact landing");
    return state;
  };
  const initial = await read();
  if (!initial.tagged) await tag(initial.tag, initial.landing);
  const tagged = await read();
  if (!tagged.tagged) throw new Error("Source did not confirm the exact landing tag");
  if (!tagged.published) {
    await create(tagged.tag, tagged.notes);
    const published = await read();
    if (!published.tagged || !published.published)
      throw new Error("Source did not confirm publication");
  }
  return { kind: "published", tag: tagged.tag, landing: tagged.landing, reused: tagged.published };
}

export function requireMergedSourceProposal(
  data: unknown,
  branch: string,
  head: string,
  title: string,
) {
  const page = sourceObject(data);
  if (!Array.isArray(page.items)) throw new Error("Invalid Source proposal list");
  const matches = page.items
    .map(sourceObject)
    .filter(
      (row) =>
        row.headSha === head &&
        row.head === branch &&
        row.base === "main" &&
        row.author === "rolling-release[app]" &&
        row.title === title &&
        row.state === "merged" &&
        row.draft === false,
    );
  if (matches.length !== 1)
    throw new Error("Source did not confirm one ready, merged release proposal");
}

const recovery = {
  landing: "5bdc1ecfeb014c0adff8b866625abab33898cf7f",
  producer: "63e337682d10070e8a805f00237ed35d053ec30a",
  version: "0.1.0",
};

export async function publishSourceFromProtectedJob(
  root: string,
  env: NodeJS.ProcessEnv,
  inspectOnly = false,
  readRefs = sourceRefs,
) {
  const job = requireSourceJob(env, (await git(root, "rev-parse", "HEAD")).trim());
  const event = env.ROLLING_RELEASE_SOURCE_CONTEXT_EVENT;
  const eventHead = sha(env.TANSTACK_SOURCE_SHA);
  const landing = event === "push" ? eventHead : sha(env.ROLLING_RELEASE_SOURCE_RETRY_LANDING);
  const recovering = event === "manual";
  if (recovering && landing !== recovery.landing)
    throw new Error("Source manual recovery is limited to the original private pilot landing");

  const path = ".rolling-release/review.json";
  const record = await blob(root, landing, path);
  const source = sha((await git(root, "rev-parse", landing + "^1")).trim());
  if (!record || record === (await blob(root, source, path))) {
    if (recovering) throw new Error("The requested recovery has no new release record");
    return { kind: "no-release" };
  }
  const review = sourceObject(JSON.parse(record));
  // These inputs are already part of the landed release record. Recompute all
  // bytes and bind the reconstructed commit to Source's merged PR list below.
  if (!Array.isArray(review.changes) || review.changes.length > 1000)
    throw new Error("Invalid Source release record changes");
  const config = await readReleaseConfig(root, source);
  const { baseline, previousVersion } = await boundary(root, source, config.startSha);
  const producer = recovering ? recovery.producer : sha(env.ROLLING_RELEASE_PRODUCER_SHA);
  const plan = await planSource(
    root,
    pilotRepository,
    producer,
    source,
    baseline,
    previousVersion,
    review.changes,
    config,
    "source",
  );
  if (
    plan.kind !== "release" ||
    plan.review.publishImage !== false ||
    (recovering && plan.review.version !== recovery.version) ||
    plan.files.get(path) !== record
  )
    throw new Error("Source landing does not reproduce the release record");

  const title = "chore(release): prepare v" + plan.review.version;
  const { head } = await preparePilotCommit(root, source, title, plan.files);
  if (
    (await git(root, "show", "-s", "--format=%P", landing)).trim() !== source ||
    !(await verifyLandingTree(root, landing, head, source))
  )
    throw new Error("Source landing does not match the exact generated proposal tree");
  const branch = recovering ? "release/pilot-" + source : "release/next";
  const tag = "v" + plan.review.version;
  const expected = { landing, tag, notes: plan.review.markdown };
  const remote = { repository: pilotRepository };
  const origin = await protectedPilotGitOrigin(root);
  await readRefs(root, remote, true, origin);
  const inspect = async () => {
    verifySourceJobRepository(await job.read(""));
    const rules = await job.read("/ci/rules");
    const tags = await job.read("/tag-rules");
    if (
      !Array.isArray(rules) ||
      !rules
        .map(sourceObject)
        .some(
          (rule) =>
            rule.pattern === "main" &&
            rule.requirePull === true &&
            rule.requireUpToDate === true &&
            rule.requireLinearHistory === true,
        ) ||
      !Array.isArray(tags) ||
      !tags.map(sourceObject).some((rule) => rule.pattern === "v*")
    )
      throw new Error("Source pilot requires native main pull-request and stable tag protection");
    requireMergedSourceProposal(await job.pulls(branch), branch, head, title);

    const refs = await readRefs(root, remote, false, origin);
    if (!(await ancestor(root, landing, sha(refs.get("refs/heads/main")))))
      throw new Error("Source release landing is outside protected main");
    const ref = "refs/tags/" + tag;
    const target = refs.get(ref + "^{}") ?? refs.get(ref);
    if (target && target !== landing)
      throw new Error("Source stable tag conflicts with the landing");
    const raw = await job.read(`/releases/tags/${tag}`);
    const release = raw === null ? null : sourceRelease(raw, tag);
    if (
      release &&
      (!target ||
        release.target !== landing ||
        release.name !== tag ||
        release.body !== expected.notes ||
        release.draft ||
        release.prerelease ||
        release.fileCount !== 0)
    )
      throw new Error("Source release conflicts with the exact landed version or notes");
    return { ...expected, tagged: Boolean(target), published: Boolean(release) };
  };
  if (inspectOnly) {
    const checked = await inspect();
    return {
      kind: "preflight",
      landing: checked.landing,
      tag: checked.tag,
      tagged: checked.tagged,
      published: checked.published,
    };
  }
  return publishLandedSourcePilot(
    expected,
    inspect,
    async (version, target) => {
      if ((await protectedPilotGitOrigin(root)) !== origin)
        throw new Error("Source changed the protected checkout's Git origin");
      await git(
        root,
        "-c",
        "http.followRedirects=false",
        "push",
        "--no-follow-tags",
        "origin",
        target + ":refs/tags/" + version,
      ).catch(() => {
        throw new Error("Source protected tag push failed for the exact pilot remote");
      });
    },
    async (version, body) => {
      await job.publish({ tag: version, name: version, body, draft: false });
    },
  );
}

async function protectedPilotGitOrigin(root: string) {
  // Source may provision a distinct internal Git host. Use only the native
  // checkout's single, credential-free origin for this repository.
  const origin = (await git(root, "remote", "get-url", "--all", "origin")).trim();
  const push = (await git(root, "remote", "get-url", "--push", "--all", "origin")).trim();
  const url = URL.parse(origin);
  if (
    !url ||
    origin !== push ||
    !/^https?:\/\/[a-z0-9.-]+(?::[0-9]+)?\//iu.test(origin) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/@" + pilotRepository + ".git" ||
    origin !== url.origin + url.pathname
  )
    throw new Error("Source protected job requires the exact pilot checkout origin");
  return origin;
}
