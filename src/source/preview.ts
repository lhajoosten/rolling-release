import { inspectCommit, inspectPendingRelease } from "../git.ts";
import { readReleaseConfig } from "../controller/config.ts";
import { boundary, generated } from "../controller/cycle.ts";
import { action } from "../controller/history.ts";
import { git } from "../controller/local.ts";
import { repoName, sha } from "../controller/remote.ts";
import { createReview, serializeReview } from "../controller/review.ts";
import { planRelease, type Change } from "../release/core.ts";

export const sourceBlocker =
  "Source writes disabled: installation access, native branch protection, trusted CI and publication capabilities have not been verified.";

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid Source evidence");
  return Object.fromEntries(Object.entries(value));
}

// This is an offline interchange format, not a claim about the Source REST schema.
function landingEvidence(raw: unknown, repository: string) {
  const row = record(raw);
  if (
    invalidLanding(row, repository) ||
    typeof row.number !== "number" ||
    !Number.isSafeInteger(row.number) ||
    row.number < 1 ||
    typeof row.title !== "string" ||
    typeof row.body !== "string" ||
    !(row.author === null || typeof row.author === "string") ||
    invalidHead(row)
  )
    throw new Error("Missing or unsupported Source PR evidence");
  const change: Change = {
    number: row.number,
    title: row.title,
    author: row.author,
    requiredAction: action(row.body, row.number),
  };
  return {
    change,
    landing: sha(row.landing),
    head: sha(row.head),
    parent: sha(row.parent),
    sameRepositoryHead: row.headRepository === repository,
  };
}

export async function sourceChanges({
  root,
  repository,
  baseline,
  source,
  rows,
  readSquashedHeadTree,
  readNativeSourceHead,
}: {
  root: string;
  repository: string;
  baseline: string;
  source: string;
  rows: unknown;
  readSquashedHeadTree?: ((head: string) => Promise<string>) | undefined;
  readNativeSourceHead?: ReadNativeSourceHead | undefined;
}): Promise<Change[]> {
  const range = await inspectPendingRelease(
    root,
    { kind: "bootstrap", commitSha: baseline },
    source,
  );
  if (!Array.isArray(rows) || rows.length > 1000 || range.commitShas.length > 1000)
    throw new Error("Invalid or oversized Source association set");
  const uncovered = new Set(range.commitShas);
  const byLanding = indexLandings(rows, repository);

  const changes: Change[] = [];
  let cursor = source;
  while (cursor !== baseline) {
    const item = byLanding.get(cursor);
    if (!item) throw new Error("Missing Source PR association at " + cursor);
    const parentShas = await coverLanding(root, item, uncovered);

    const parent = sha(parentShas[0]);
    if (parent === item.parent) {
      await verifyKnownLanding(root, item, parentShas, uncovered, readSquashedHeadTree);
    } else {
      await verifyUpdatedSquash(root, item, parentShas, readNativeSourceHead);
    }

    changes.push(item.change);
    byLanding.delete(cursor);
    cursor = parent;
  }
  if (byLanding.size || uncovered.size)
    throw new Error("Source evidence does not cover exactly the release range");
  return changes.toSorted((a, b) => a.number - b.number);
}

export async function previewSource(
  root: string,
  repository: string,
  producer: string,
  raw: unknown,
) {
  const evidence = record(raw);
  const source = sha(evidence.source);
  if (
    repoName(repository) !== evidence.repository ||
    evidence.branch !== "main" ||
    evidence.schema !== 1 ||
    (await git(root, "rev-parse", "HEAD")).trim() !== source
  )
    throw new Error("Source snapshot does not match the selected repository and checkout");
  const config = await readReleaseConfig(root, source);
  const { baseline, previousVersion } = await boundary(root, source, config.startSha);
  if (baseline !== evidence.baseline || previousVersion !== evidence.previousVersion)
    throw new Error("Source stable boundary differs from local Git history");
  const changes = await sourceChanges({ root, repository, baseline, source, rows: evidence.pulls });
  return planSource({
    root,
    repository,
    producer,
    source,
    baseline,
    previousVersion,
    changes,
    config,
  });
}

export async function planSource({
  root,
  repository,
  producer,
  source,
  baseline,
  previousVersion,
  changes,
  config,
  provider,
}: {
  root: string;
  repository: string;
  producer: string;
  source: string;
  baseline: string;
  previousVersion: string | null;
  changes: Change[];
  config: Awaited<ReturnType<typeof readReleaseConfig>>;
  provider?: "source";
}) {
  const input = {
    repository,
    previousVersion,
    changes,
    targetMajor: config.targetMajor,
    ...(provider ? { provider } : {}),
  };

  const plan = planRelease(input);
  const status = { writes: false, blocker: sourceBlocker, source, baseline, changes };
  if (plan.kind === "pending") return { ...status, kind: plan.kind };
  const files = await generated({ root, source, previousVersion }, plan, config.versionDirectories);
  const review = createReview({
    ...input,
    producer: sha(producer),
    branch: "main",
    baseline,
    source,
    files,
    ...(config.publishImage === false ? { publishImage: false as const } : {}),
  });
  files.set(".rolling-release/review.json", serializeReview(review));
  return { ...status, kind: plan.kind, review, files };
}
function invalidLanding(row: Record<string, unknown>, repository: string) {
  return row.repository !== repository || row.base !== "main" || row.state !== "merged";
}
function invalidHead(row: Record<string, unknown>) {
  return (
    typeof row.headRef !== "string" ||
    !row.headRef.trim() ||
    /^(?:release\/|release-log(?:-series)?\/)/u.test(row.headRef)
  );
}
function indexLandings(rows: unknown[], repository: string) {
  const byLanding = new Map<string, ReturnType<typeof landingEvidence>>();
  const numbers = new Set<number>();
  for (const raw of rows) {
    const item = landingEvidence(raw, repository);
    if (byLanding.has(item.landing) || numbers.has(item.change.number))
      throw new Error("Ambiguous Source PR association at " + item.landing);
    byLanding.set(item.landing, item);
    numbers.add(item.change.number);
  }
  return byLanding;
}
async function coverSideHistory(
  root: string,
  item: ReturnType<typeof landingEvidence>,
  uncovered: Set<string>,
) {
  // A native two-parent merge may include the PR's side history. Attribute
  // only what that exact second parent introduced, with no overlap or gaps.

  const side = (await git(root, "rev-list", item.head, "^" + item.parent)).trim();
  for (const commit of side ? side.split("\n") : []) {
    if (!uncovered.delete(commit)) throw new Error("Ambiguous Source merge history at " + commit);
  }
}
async function verifyKnownLanding(
  root: string,
  item: ReturnType<typeof landingEvidence>,
  parents: readonly string[],
  uncovered: Set<string>,
  readSquashedHeadTree?: (head: string) => Promise<string>,
) {
  if (parents.length === 2) await coverSideHistory(root, item, uncovered);
  await verifyHeadTree(root, item, parents, readSquashedHeadTree);
}

async function verifyHeadTree(
  root: string,
  item: ReturnType<typeof landingEvidence>,
  parentShas: readonly string[],
  readSquashedHeadTree?: (head: string) => Promise<string>,
) {
  const cursor = item.landing;
  const landingTree = (await git(root, "rev-parse", cursor + "^{tree}")).trim();
  let headTree: string;
  try {
    headTree = (await git(root, "rev-parse", item.head + "^{commit}^{tree}")).trim();
  } catch (error) {
    // The exact original head may be unavailable to Git after a squash and
    // branch deletion. Only a native caller can supply its canonical tree.
    // Two-parent merges still require the local object and full side history.
    if (parentShas.length !== 1 || !readSquashedHeadTree) throw error;
    headTree = await readSquashedHeadTree(item.head);
  }
  if (headTree !== landingTree)
    throw new Error("Source head tree differs from landing at " + cursor);
}
async function coverLanding(
  root: string,
  item: ReturnType<typeof landingEvidence>,
  uncovered: Set<string>,
) {
  const cursor = item.landing;
  const { parentShas } = await inspectCommit(root, cursor);
  if (
    parentShas.length === 0 ||
    parentShas.length > 2 ||
    (parentShas.length === 2 && parentShas[1] !== item.head) ||
    !uncovered.delete(cursor)
  )
    throw new Error("Unsupported merge or inconsistent Source parent at " + cursor);
  return parentShas;
}

type ReadNativeSourceHead = (head: string) => Promise<{ tree: string; parents: string[] }>;

async function verifyUpdatedSquash(
  root: string,
  item: ReturnType<typeof landingEvidence>,
  parents: readonly string[],
  readHead?: ReadNativeSourceHead,
) {
  const parent = sha(parents[0]);
  const blocker =
    "Source landing migration blocker for PR #" +
    item.change.number +
    " at " +
    item.landing +
    ": recorded base " +
    item.parent +
    " differs from Git parent " +
    parent;
  if (!readHead || parents.length !== 1 || !item.sameRepositoryHead) throw new Error(blocker);
  if (!(await recordedOnFirstParent(root, item.parent, parent).catch(() => false)))
    throw new Error(blocker);

  // Source may keep the old comparison base after synchronizing a PR with
  // main. Its exact original head must name the actual Git parent and tree.
  const head = await readHead(item.head);
  const landedTree = (await git(root, "rev-parse", item.landing + "^{tree}")).trim();
  if (head.parents.length > 2 || !head.parents.includes(parent) || head.tree !== landedTree)
    throw new Error(blocker + "; Source head does not prove the updated squash");
}

async function recordedOnFirstParent(root: string, recorded: string, parent: string) {
  const range = (await git(root, "rev-list", "--first-parent", recorded + ".." + parent)).trim();
  if (!range) return false;
  const oldest = sha(range.split("\n").at(-1));
  return (await git(root, "rev-parse", oldest + "^1")).trim() === recorded;
}
