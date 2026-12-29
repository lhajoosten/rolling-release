import { blob, git } from "../controller/local.ts";
import { boundary, verifyLandingTree } from "../controller/cycle.ts";
import { sha } from "../controller/remote.ts";
import { readReleaseConfig } from "../controller/config.ts";
import { fetchSourceHead, sourcePullNumbers } from "./lifecycle.ts";
import { mergedPull, sourceNumber, sourceObject, type SourceReader } from "./remote.ts";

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

type ReadLandingEvidence = (path: string) => Promise<unknown>;

function closedPullRows(items: unknown): unknown[] {
  if (!Array.isArray(items) || items.length > 100)
    throw new Error("Invalid Source closed pull request page");
  return items;
}

function closedPullPage(response: unknown, cursor: number | undefined) {
  const page = sourceObject(response);
  const rows = closedPullRows(page.items);
  let last = cursor;
  const numbers: number[] = [];
  for (const raw of rows) {
    const row = sourceObject(raw);
    const number = sourceNumber(row.number);
    if (last !== undefined && number >= last)
      throw new Error("Ambiguous Source closed pull request pagination");
    last = number;
    if (row.state === "merged" && row.base === "main") numbers.push(number);
  }
  if (page.next === null) return { numbers, next: null };
  const next = sourceNumber(page.next);
  if (rows.length === 0 || next !== last)
    throw new Error("Invalid Source closed pull request cursor");
  return { numbers, next };
}

async function* mergedCandidates(read: ReadLandingEvidence, landings: ReadonlySet<string>) {
  let cursor: number | undefined;
  for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
    const path = "/pulls?state=closed" + (cursor === undefined ? "" : "&cursor=" + cursor);
    const { numbers, next } = closedPullPage(await read(path), cursor);
    for (let offset = 0; offset < numbers.length; offset += 4) {
      yield await Promise.all(
        numbers.slice(offset, offset + 4).map(async (number) => {
          const raw = sourceObject(await read("/pulls/" + number));
          if (sourceNumber(raw.number) !== number)
            throw new Error("Invalid Source pull request detail identity");
          if (typeof raw.mergeCommitSha !== "string" || !landings.has(raw.mergeCommitSha))
            return null;
          return mergedPull(raw, number);
        }),
      );
    }
    if (next === null) return;
    cursor = next;
  }
  throw new Error("Source closed pull request search exceeded ten pages");
}

export async function selfPullNumbers(root: string, input: string, read: ReadLandingEvidence) {
  if (input) return sourcePullNumbers(input);
  const source = sha((await git(root, "rev-parse", "HEAD")).trim());
  const config = await readReleaseConfig(root, source);
  const { baseline } = await boundary(root, source, config.startSha);
  const range = (
    await git(root, "rev-list", "--first-parent", "--max-count=1001", baseline + ".." + source)
  ).trim();
  if (!range) return [];
  const landings = new Set(range.split("\n"));
  if (landings.size > 1000) throw new Error("Source release range exceeds 1000 landings");

  return sourceLandingPullNumbers(landings, read);
}

export async function sourceLandingPullNumbers(
  landings: ReadonlySet<string>,
  read: ReadLandingEvidence,
) {
  // Source's list is ordered by PR number, not landing order. Scan the bounded
  // list through its final cursor so an older PR cannot hide a second match.
  const byLanding = new Map<string, number>();
  for await (const batch of mergedCandidates(read, landings)) {
    for (const pull of batch) {
      if (!pull) continue;
      if (byLanding.has(pull.landing))
        throw new Error("Ambiguous Source PR association at " + pull.landing);
      byLanding.set(pull.landing, pull.number);
    }
  }

  return [...landings].map((landing) => {
    const number = byLanding.get(landing);
    if (number === undefined)
      throw new Error(
        "Source landing migration blocker: Missing Source PR association at " + landing,
      );
    return number;
  });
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
