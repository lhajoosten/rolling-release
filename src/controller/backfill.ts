import { ensureProposalHead, verifyBackfillCommit } from "./cycle.ts";
import { renderRelease, type Change } from "../release/core.ts";
import { readChanges } from "./history.ts";
import { ancestor, blob, git, stableHistory, type StableTag } from "./local.ts";
import { Remote, sha } from "./remote.ts";
import { readReleaseConfig } from "./config.ts";

const branch = "release/changelog-backfill";
const title = "docs(changelog): rebuild historical releases";
const body =
  "Rebuilt stable releases from Git tag ancestry and captured GitHub PR metadata. Review the replacement CHANGELOG.md.";

type CollectChanges = (
  root: string,
  repository: string,
  base: string | null,
  head: string,
) => Promise<readonly Change[]>;

async function historicalSection(
  root: string,
  repository: string,
  tag: StableTag,
  { base, previousVersion }: { base: string | null; previousVersion: string | null },
  { seen, collect }: { seen: Set<number>; collect: CollectChanges },
) {
  if (base && !(await ancestor(root, base, tag.commit)))
    throw new Error("Starting boundary is outside " + tag.name);
  try {
    const changes = await collect(root, repository, base, tag.commit);
    for (const change of changes) {
      if (seen.has(change.number))
        throw new Error("PR appears in two tag ranges: #" + change.number);
      seen.add(change.number);
    }
    return {
      markdown: renderRelease({
        repository,
        version: tag.version,
        previousVersion,
        changes,
      }).trimEnd(),
      evidence:
        tag.name + " (" + tag.commit + "): " + changes.map((pr) => "#" + pr.number).join(", "),
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Cannot rebuild ${tag.name} (${base ?? "beginning"}..${tag.commit}): ${detail}`,
      { cause: error },
    );
  }
}

export async function historicalChangelog(
  root: string,
  repository: string,
  head: string,
  start: string | null,
  collect: CollectChanges = readChanges,
) {
  const tags = await stableHistory(root, head);
  if (!tags.length) throw new Error("No reachable stable version tags");
  const sections: string[] = [];
  const evidence: string[] = [];
  const seen = new Set<number>();
  let previous: StableTag | null = null;
  for (const tag of tags) {
    const section = await historicalSection(
      root,
      repository,
      tag,
      { base: previous?.commit ?? start, previousVersion: previous?.version ?? null },
      { seen, collect },
    );
    sections.push(section.markdown);
    evidence.push(section.evidence);
    previous = tag;
  }
  return {
    markdown: "# Changelog\n\n" + sections.toReversed().join("\n\n") + "\n",
    tags,
    evidence,
  };
}

async function proposalNeedsUpdate(
  root: string,
  remote: Remote,
  source: string,
  markdown: string,
  { prior, pr }: { prior: string | null; pr: Awaited<ReturnType<Remote["openProposal"]>> },
) {
  if ((await blob(root, source, "CHANGELOG.md")) === markdown) {
    if (pr)
      throw new Error(
        "Backfill is already on main; close the obsolete proposal and remove its branch",
      );
    return false;
  }
  if (!prior && !pr) return true;
  if (!pr || prior !== pr.head)
    throw new Error("Unowned or conflicting historical changelog proposal");
  return (await verifyExistingBackfill(root, remote, source, pr, markdown)) !== source;
}

async function verifyExistingBackfill(
  root: string,
  remote: Remote,
  source: string,
  pr: NonNullable<Awaited<ReturnType<Remote["openProposal"]>>>,
  markdown: string,
) {
  const head = pr.head;
  await ensureProposalHead(root, remote, pr.pull);
  await verifyBackfillCommit(remote, head);
  const parent = sha((await git(root, "rev-parse", head + "^")).trim());
  if (
    (await git(root, "diff", "--name-only", "-z", parent, head)) !== "CHANGELOG.md\0" ||
    !(await git(root, "ls-tree", head, "--", "CHANGELOG.md")).startsWith("100644 blob ") ||
    (await blob(root, head, "CHANGELOG.md")) !== markdown ||
    pr.title !== title ||
    pr.body !== body ||
    !(await ancestor(root, parent, source))
  )
    throw new Error("Existing backfill proposal differs; review it before starting another");
  return parent;
}

async function recheckHistoricalTags(remote: Remote, tags: StableTag[]) {
  for (const tag of tags)
    if ((await remote.tag(tag.name)) !== tag.commit)
      throw new Error("Historical tag changed: " + tag.name);
}

export async function runBackfill(root: string, repository: string) {
  const remote = new Remote(
    repository,
    process.env.GITHUB_TOKEN ?? "",
    process.env.ROLLING_RELEASE_BOT ?? "",
  );
  const source = sha((await git(root, "rev-parse", "HEAD")).trim());
  if (source !== (await remote.ref("heads/main")))
    throw new Error("Check out current main for backfill");
  const config = await readReleaseConfig(root, source);
  const { markdown, tags, evidence } = await historicalChangelog(
    root,
    repository,
    source,
    process.env.ROLLING_RELEASE_START_SHA || config.startSha || null,
  );
  console.log(
    "Historical PR titles use available GitHub PR metadata at capture time. Merge-time titles may differ.\n" +
      evidence.join("\n"),
  );
  const recheck = () => recheckHistoricalTags(remote, tags);
  await recheck();
  const prior = await remote.ref("heads/" + branch);
  const pr = await remote.openProposal(branch);
  if (!(await proposalNeedsUpdate(root, remote, source, markdown, { prior, pr }))) return;
  const { title: expectedTitle, body: expectedBody } = pr ?? {};
  await remote.writeProposal({
    branch,
    source,
    previous: prior,
    number: pr?.number ?? null,
    title,
    body,
    expectedTitle,
    expectedBody,
    files: new Map([["CHANGELOG.md", markdown]]),
    recheck,
  });
}
