import { blob, git } from "../controller/local.ts";
import { boundary, verifyLandingTree } from "../controller/cycle.ts";
import { sha } from "../controller/remote.ts";
import { readReleaseConfig } from "../controller/config.ts";
import { fetchSourceHead, sourcePullNumbers } from "./lifecycle.ts";
import { sourceObject, type SourceReader } from "./remote.ts";

const migrated = {
  proposal: 245,
  tag: "v1.2.0",
  head: "6a6c4cc33f6513e1746115b479051af4b5dce4d0",
  landing: "1319b2c6e9e7fc74cd2d63184635aef99546ddc7",
  bot: "rolling-release-log[bot]",
};

export async function latestSourceLanding(root: string, head: string) {
  return sha(
    (
      await git(
        root,
        "log",
        "--first-parent",
        "-1",
        "--format=%H",
        head,
        "--",
        ".rolling-release/review.json",
      )
    ).trim(),
  );
}

// Do not include the previous release PR in the next batch while publication is incomplete.
export async function requirePublishedSourceBoundary(
  root: string,
  source: string,
  refs: ReadonlyMap<string, string>,
  remote: Pick<SourceReader, "release">,
) {
  const record = await blob(root, source, ".rolling-release/review.json");
  if (!record) return;
  const review = sourceObject(JSON.parse(record));
  if (review.provider !== "source") return;
  const landing = await latestSourceLanding(root, source);
  if (typeof review.version !== "string" || !/^\d+\.\d+\.\d+$/u.test(review.version))
    throw new Error("Invalid latest Source release version");
  const tag = "v" + review.version;
  const ref = "refs/tags/" + tag;
  const target = refs.get(ref + "^{}") ?? refs.get(ref);
  if (target && target !== landing) throw new Error("Source tag conflicts with the latest landing");
  await requireStableRelease(remote, tag, target, landing);
}

export async function selfPullNumbers(root: string, input: string) {
  if (input) return sourcePullNumbers(input);
  const source = sha((await git(root, "rev-parse", "HEAD")).trim());
  const config = await readReleaseConfig(root, source);
  const { baseline } = await boundary(root, source, config.startSha);
  // Subjects only nominate candidates. Native PR details and Git trees must
  // independently match every first-parent landing before these can plan a release.
  const subjects = (
    await git(root, "log", "--first-parent", "--format=%s", baseline + ".." + source)
  ).trim();
  if (!subjects) return [];
  const numbers = subjects.split("\n").map((subject) => {
    const match =
      /^Merge pull request #([1-9]\d*)(?:\s|$)/u.exec(subject) ?? /\(#([1-9]\d*)\)$/u.exec(subject);
    if (!match?.[1])
      throw new Error("Set ROLLING_RELEASE_SOURCE_PULLS for a Source landing without a PR hint");
    return match[1];
  });
  return sourcePullNumbers(numbers.join(","));
}

export async function selfProposalRef(
  root: string,
  remote: Pick<SourceReader, "repository" | "pull">,
  refs: ReadonlyMap<string, string>,
  source: string,
) {
  const head = refs.get("refs/heads/release/next");
  if (!head) return { status: "absent" };
  if (head !== migrated.head) return { status: "occupied", head };
  const pull = await migratedProposal(remote, refs, head);

  await git(root, "merge-base", "--is-ancestor", migrated.landing, source);
  await fetchSourceHead(root, head);
  if (!(await verifyLandingTree(root, migrated.landing, head, pull.parent)))
    throw new Error("Source legacy release branch does not match the tagged landing tree");
  return {
    status: "retired",
    head,
    proposal: migrated.proposal,
    landing: migrated.landing,
    tag: migrated.tag,
  };
}
async function requireStableRelease(
  remote: Pick<SourceReader, "release">,
  tag: string,
  target: string | undefined,
  landing: string,
) {
  const release = target ? await remote.release(tag) : null;
  if (
    !release ||
    release.target !== landing ||
    release.draft ||
    release.prerelease ||
    release.name !== tag
  )
    throw new Error(
      "Source " +
        tag +
        " publication incomplete. Run rolling-release from protected main with retryLanding=" +
        landing +
        " before planning again.",
    );
}
async function migratedProposal(
  remote: Pick<SourceReader, "repository" | "pull">,
  refs: ReadonlyMap<string, string>,
  head: string,
) {
  const boundaryRef = "refs/tags/" + migrated.tag;
  const tagged = refs.get(boundaryRef + "^{}") ?? refs.get(boundaryRef);
  const pull = await remote.pull(migrated.proposal);
  if (
    tagged !== migrated.landing ||
    pull.head !== head ||
    pull.landing !== migrated.landing ||
    pull.headRepository !== remote.repository ||
    pull.headRef !== "release/next" ||
    pull.author !== migrated.bot ||
    pull.title !== "chore(release): prepare " + migrated.tag
  )
    throw new Error("Source legacy proposal does not match its migrated owner, landing and tag");
  return pull;
}
