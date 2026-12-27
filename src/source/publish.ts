import {
  requireSourceJob,
  requireSourceReleaseRules,
  verifySourceJobRepository,
} from "./job-context.ts";
import { readReleaseConfig } from "../controller/config.ts";
import { boundary, verifyGeneratedTree } from "../controller/cycle.ts";
import { ancestor, blob, git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { buildSourceImage, sourceRegistry } from "../registry/source.ts";
import { latestSourceLanding } from "./self-consumer.ts";
import { planSource } from "./preview.ts";
import { sourceCheckoutOrigin, sourceRefs } from "./lifecycle.ts";
import { pilotRepository, selfRepository, sourceObject, sourceRelease } from "./remote.ts";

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
  const repository = job.repository;
  const { eventHead, landing, recovering, pilotRecovery } = publicationEvent(env, repository);

  const readLandingRecord = async () => {
    const path = ".rolling-release/review.json";
    await verifyRecovery(root, repository, eventHead, landing, recovering);

    const record = await blob(root, landing, path);
    if (!record) {
      if (recovering) throw new Error("The requested recovery has no release record");
      return null;
    }
    const source = sha((await git(root, "rev-parse", landing + "^1")).trim());
    if (record === (await blob(root, source, path))) {
      if (recovering) throw new Error("The requested recovery has no new release record");
      return null;
    }

    // The push trigger skips CI direct pushes. The native pull-required rule
    // governs human merges; the event's prior tip must be the landing's sole parent.
    if (!recovering && env.ROLLING_RELEASE_SOURCE_CONTEXT_BEFORE !== source)
      throw new Error("Source release must be a single landing on the protected push base");
    if ((await git(root, "show", "-s", "--format=%P", landing)).trim() !== source)
      throw new Error("Source release requires a linear landing");
    return { source, path, record };
  };
  const metadata = await readLandingRecord();
  if (!metadata) return { kind: "no-release" };
  const { source, path, record } = metadata;

  const reconstructPlan = async () => {
    const review = sourceObject(JSON.parse(record));
    if (!Array.isArray(review.changes) || review.changes.length > 1000)
      throw new Error("Invalid Source release record changes");
    const config = await readReleaseConfig(root, source);
    const { baseline, previousVersion } = await boundary(root, source, config.startSha);
    const producer = pilotRecovery
      ? recovery.producer
      : repository === selfRepository
        ? source
        : sha(env.ROLLING_RELEASE_PRODUCER_SHA);
    const verifyBoundary = () => {
      if (
        review.provider !== "source" ||
        review.repository !== repository ||
        review.branch !== "main" ||
        review.source !== source ||
        review.baseline !== baseline ||
        review.previousVersion !== previousVersion ||
        review.producer !== producer
      )
        throw new Error("Source release record does not match the captured Source boundary");
    };
    verifyBoundary();

    const plan = await planSource({
      root,
      repository,
      producer,
      source,
      baseline,
      previousVersion,
      changes: review.changes,
      config,
      provider: "source",
    });
    if (
      plan.kind !== "release" ||
      (pilotRecovery && plan.review.version !== recovery.version) ||
      plan.files.get(path) !== record
    )
      throw new Error("Source landing does not reproduce the release record");

    await verifyGeneratedTree(root, source, landing, plan.files);
    return plan;
  };
  const plan = await reconstructPlan();

  const tag = "v" + plan.review.version;
  const expected = { landing, tag, notes: plan.review.markdown };
  const imageInput = { repository, landing, tag };
  const selectImage = () => {
    const output = env.ROLLING_RELEASE_SOURCE_OUTPUT;
    if (
      output !== undefined &&
      (output !== "native" ||
        repository !== selfRepository ||
        env.ROLLING_RELEASE_SOURCE_OCI_REPOSITORY ||
        env.ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION)
    )
      throw new Error("Invalid Source release output configuration");
    const image =
      output !== "native" && plan.review.publishImage !== false
        ? sourceRegistry({
            ...imageInput,
            destination: env.ROLLING_RELEASE_SOURCE_OCI_REPOSITORY ?? "",
            authorization: env.ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION ?? "",
          })
        : null;
    return image;
  };
  const image = selectImage();

  const releaseBody = (digest: string | null) =>
    image && digest
      ? expected.notes + "\nOCI image: " + image.image + "@" + digest + "\n"
      : expected.notes;
  const remote = { repository };
  const origin = await sourceCheckoutOrigin(root, repository);
  const inspect = async () => {
    verifySourceJobRepository(await job.read(""), repository);
    await requireSourceReleaseRules(job);

    const inspectRefs = async () => {
      const refs = await readRefs(root, remote, true, origin, { tag, landing });
      if (recovering && repository === selfRepository && refs.get("refs/heads/main") !== eventHead)
        throw new Error("Source main advanced during release recovery");
      if (!(await ancestor(root, landing, sha(refs.get("refs/heads/main")))))
        throw new Error("Source release landing is outside protected main");
      const ref = "refs/tags/" + tag;
      const object = refs.get(ref);
      const target = object && (refs.get(ref + "^{}") ?? object);
      if (target && target !== landing)
        throw new Error("Source stable tag conflicts with the landing");
      return target;
    };
    const target = await inspectRefs();

    const raw = await job.read(`/releases/tags/${tag}`);
    const release = raw === null ? null : sourceRelease(raw, tag);
    const digest = image ? await image.existing() : null;
    if (release && image && !digest)
      throw new Error("Published Source release has no matching OCI image digest.");

    const verifyPublishedRelease = () => {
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
    };
    verifyPublishedRelease();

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
      if ((await sourceCheckoutOrigin(root, repository)) !== origin)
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
        throw new Error("Source protected tag push failed for the configured repository");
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
function publicationEvent(env: NodeJS.ProcessEnv, repository: string) {
  const event = env.ROLLING_RELEASE_SOURCE_CONTEXT_EVENT;
  const eventHead = sha(env.TANSTACK_SOURCE_SHA);
  const landing = event === "push" ? eventHead : sha(env.ROLLING_RELEASE_SOURCE_RETRY_LANDING);
  const recovering = event === "manual";
  const pilotRecovery = recovering && repository === pilotRepository;
  if (pilotRecovery && landing !== recovery.landing)
    throw new Error("Source manual recovery is limited to the original private pilot landing");
  return { eventHead, landing, recovering, pilotRecovery };
}
async function verifyRecovery(
  root: string,
  repository: string,
  eventHead: string,
  landing: string,
  recovering: boolean,
) {
  // A maintainer may resume only the latest release record on protected main.
  // Do not accept a caller-selected historical release or a side-branch commit.
  if (recovering && repository === selfRepository) {
    const latest = await latestSourceLanding(root, eventHead);
    if (landing !== latest)
      throw new Error("Source retry requires the latest release landing on main");
  }
}
