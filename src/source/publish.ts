import { requireSourceJob, verifySourceJobRepository } from "./job-context.ts";
import { readReleaseConfig } from "../controller/config.ts";
import { boundary, verifyGeneratedTree } from "../controller/cycle.ts";
import { ancestor, blob, git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { buildSourceImage, sourceRegistry } from "../registry/source.ts";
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
  if (!record) {
    if (recovering) throw new Error("The requested recovery has no release record");
    return { kind: "no-release" };
  }
  const source = sha((await git(root, "rev-parse", landing + "^1")).trim());
  if (record === (await blob(root, source, path))) {
    if (recovering) throw new Error("The requested recovery has no new release record");
    return { kind: "no-release" };
  }

  // The push trigger skips CI direct pushes. The native pull-required rule
  // governs human merges; the event's prior tip must be the landing's sole parent.
  if (!recovering && env.ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE !== source)
    throw new Error("Source release must be a single landing on the protected push base");
  if ((await git(root, "show", "-s", "--format=%P", landing)).trim() !== source)
    throw new Error("Source release requires a linear landing");

  const review = sourceObject(JSON.parse(record));
  if (!Array.isArray(review.changes) || review.changes.length > 1000)
    throw new Error("Invalid Source release record changes");
  const config = await readReleaseConfig(root, source);
  const { baseline, previousVersion } = await boundary(root, source, config.startSha);
  const producer = recovering ? recovery.producer : sha(env.ROLLING_RELEASE_PRODUCER_SHA);
  if (
    review.provider !== "source" ||
    review.repository !== pilotRepository ||
    review.branch !== "main" ||
    review.source !== source ||
    review.baseline !== baseline ||
    review.previousVersion !== previousVersion ||
    review.producer !== producer
  )
    throw new Error("Source release record does not match the captured Source boundary");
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
    (recovering && plan.review.version !== recovery.version) ||
    plan.files.get(path) !== record
  )
    throw new Error("Source landing does not reproduce the release record");

  await verifyGeneratedTree(root, source, landing, plan.files);
  const tag = "v" + plan.review.version;
  const expected = { landing, tag, notes: plan.review.markdown };
  const imageInput = { repository: pilotRepository, landing, tag };
  const image =
    plan.review.publishImage === false
      ? null
      : sourceRegistry({
          ...imageInput,
          destination: env.ROLLING_RELEASE_SOURCE_OCI_REPOSITORY ?? "",
          authorization: env.ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION ?? "",
        });
  const releaseBody = (digest: string | null) =>
    image && digest
      ? expected.notes + "\nOCI image: " + image.image + "@" + digest + "\n"
      : expected.notes;
  const remote = { repository: pilotRepository };
  const origin = await protectedPilotGitOrigin(root);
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

    const refs = await readRefs(root, remote, true, origin, { tag, landing });
    if (!(await ancestor(root, landing, sha(refs.get("refs/heads/main")))))
      throw new Error("Source release landing is outside protected main");
    const ref = "refs/tags/" + tag;
    const object = refs.get(ref);
    const target = object && (refs.get(ref + "^{}") ?? object);
    if (target && target !== landing)
      throw new Error("Source stable tag conflicts with the landing");
    const raw = await job.read(`/releases/tags/${tag}`);
    const release = raw === null ? null : sourceRelease(raw, tag);
    const digest = image ? await image.existing() : null;
    if (release && image && !digest)
      throw new Error("Published Source release has no matching OCI image digest.");

    if (
      release &&
      (!target ||
        release.target !== landing ||
        release.name !== tag ||
        release.body !== releaseBody(digest) ||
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
  if (env.ROLLING_RELEASE_SOURCE_REQUIRE_EXISTING === "true") {
    const checked = await inspect();
    if (!checked.tagged || !checked.published)
      throw new Error("Source retry requires the matching tag and published release");
    return { kind: "published", tag, landing, reused: true };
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
    async (version) => {
      const digest = image
        ? await image.publish(
            (directory) => buildSourceImage(root, imageInput, directory),
            async () => {
              const current = await inspect();
              if (!current.tagged || current.published)
                throw new Error("Source release changed before OCI publication.");
            },
          )
        : null;
      const current = await inspect();
      if (!current.tagged) throw new Error("Source tag changed before release publication.");
      if (current.published) return;
      if (image && (await image.existing()) !== digest)
        throw new Error("Source OCI image changed before release publication.");
      await job.publish({
        tag: version,
        name: version,
        body: releaseBody(digest),
        draft: false,
      });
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
