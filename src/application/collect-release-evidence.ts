import { parseReleaseConfig, releaseConfigPath } from "../domain/config/release-config.ts";
import { associateForgePullRequest, ForgeAssociationError } from "../domain/forge/association.ts";
import { isFullGitObjectId } from "../domain/git/object-id.ts";
import { forgeCursor } from "../domain/forge/cursor.ts";
import type {
  ForgePullRequest,
  ForgePullRequestSummary,
  ForgeRelease,
} from "../domain/forge/model.ts";
import type {
  NativePullRequestEvidence,
  PublishedReleaseEvidence,
  ReleasePlanEvidence,
} from "../domain/release-plan/model.ts";
import { ReleaseEvidenceCollectionError } from "../domain/release-plan/evidence.ts";
import type { Clock } from "../ports/doctor.ts";
import type {
  ForgeContractPort,
  ForgeReadFailureReason,
  ForgeReleasePageQuery,
  ForgePullRequestPageQuery,
} from "../ports/forge.ts";
import { ReleaseGitReadError, type ReleasePlanGitPort } from "../ports/release-plan.ts";
import { resolveReleaseRange, type ReleaseRangeResolution } from "./plan-release.ts";

const defaultMaximumPages = 100;
const defaultMaximumRecords = 10_000;

export interface ReleaseEvidenceCollectionLimits {
  readonly pages?: number;
  readonly records?: number;
}

export interface ReleaseEvidenceCollectionPorts {
  readonly repository: string;
  readonly git: ReleasePlanGitPort;
  readonly forge: ForgeContractPort;
  readonly clock: Clock;
  readonly limits?: ReleaseEvidenceCollectionLimits;
}

function forgeError(reason: ForgeReadFailureReason): ReleaseEvidenceCollectionError {
  if (reason === "invalid")
    return new ReleaseEvidenceCollectionError(
      "FORGE_EVIDENCE_INVALID",
      "Forge response was invalid",
    );
  return new ReleaseEvidenceCollectionError("FORGE_UNAVAILABLE", `Forge read failed: ${reason}`);
}

function paginationError(): ReleaseEvidenceCollectionError {
  return new ReleaseEvidenceCollectionError(
    "FORGE_PAGINATION_INVALID",
    "Forge pagination cursor was invalid or repeated",
  );
}

function positiveLimit(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new ReleaseEvidenceCollectionError(
      "EVIDENCE_INVALID",
      "Collection limits must be positive",
    );
  return limit;
}

function checkedCursor(value: string | null, path: string): string | null {
  try {
    return forgeCursor(value, path);
  } catch {
    throw paginationError();
  }
}

function advance(seen: Set<string>, next: string, page: number, limit: number): string {
  if (seen.has(next) || page === limit - 1) throw paginationError();
  seen.add(next);
  return next;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sameRef(a: ForgePullRequestSummary["base"], b: ForgePullRequestSummary["base"]): boolean {
  return a.repository === b.repository && a.kind === b.kind && a.name === b.name && a.sha === b.sha;
}

function samePullIdentity(
  summary: ForgePullRequestSummary,
  detail: ForgePullRequestSummary,
): boolean {
  return (
    summary.number === detail.number &&
    summary.state === detail.state &&
    summary.draft === detail.draft &&
    summary.author === detail.author &&
    sameRef(summary.base, detail.base) &&
    sameRef(summary.head, detail.head)
  );
}

function indexReleases(
  items: readonly ForgeRelease[],
  releases: Map<string, ForgeRelease>,
  releaseTags: Map<string, ForgeRelease>,
): void {
  for (const release of items) {
    const existing = releases.get(release.id);
    if (existing !== undefined && !sameJson(existing, release))
      throw new ReleaseEvidenceCollectionError(
        "FORGE_EVIDENCE_INVALID",
        `Conflicting release ${release.id}`,
      );
    const tagged = releaseTags.get(release.tag);
    if (tagged !== undefined && !sameJson(tagged, release))
      throw new ReleaseEvidenceCollectionError(
        "BASELINE_EVIDENCE_CONFLICT",
        `Conflicting release tag ${release.tag}`,
      );
    releases.set(release.id, release);
    releaseTags.set(release.tag, release);
  }
}

export async function collectPublishedReleases(
  ports: Pick<ReleaseEvidenceCollectionPorts, "repository" | "forge">,
  pageLimit = defaultMaximumPages,
  recordLimit = defaultMaximumRecords,
): Promise<readonly PublishedReleaseEvidence[]> {
  const releases = new Map<string, ForgeRelease>();
  const releaseTags = new Map<string, ForgeRelease>();
  const releaseCursors = new Set<string>();
  let releaseCursor: string | undefined;
  for (let page = 0; page < pageLimit; page++) {
    if (releaseCursor !== undefined) checkedCursor(releaseCursor, "releasePage.cursor");
    const query: ForgeReleasePageQuery = {
      repository: ports.repository,
      ...(releaseCursor === undefined ? {} : { cursor: releaseCursor }),
    };
    const result = await ports.forge.readReleasePage(query);
    if (!result.ok) throw forgeError(result.reason);
    indexReleases(result.value.items, releases, releaseTags);
    if (releases.size > recordLimit)
      throw new ReleaseEvidenceCollectionError(
        "FORGE_EVIDENCE_INVALID",
        "Forge release collection is too large",
      );
    const next = checkedCursor(result.value.next, "releasePage.next");
    if (next === null) break;
    releaseCursor = advance(releaseCursors, next, page, pageLimit);
  }

  const publishedReleases: PublishedReleaseEvidence[] = [...releases.values()]
    .toSorted((left, right) => {
      if (left.tag === right.tag) return 0;
      return left.tag < right.tag ? -1 : 1;
    })
    .map((release) => ({
      tag: release.tag,
      targetOid: release.targetOid,
      draft: release.draft,
      prerelease: release.prerelease,
    }));

  return publishedReleases;
}

function supportsReads(ports: ReleaseEvidenceCollectionPorts): boolean {
  return !(
    !ports.forge.supported ||
    !ports.forge.capabilities.readRepository ||
    !ports.forge.capabilities.readPullRequests ||
    !ports.forge.capabilities.readCommits ||
    (ports.forge.kind === "ado"
      ? !ports.forge.verifySnapshot
      : !ports.forge.capabilities.readReleases)
  );
}

async function readSnapshot(ports: ReleaseEvidenceCollectionPorts) {
  const snapshot = await ports.git.readSnapshot();
  if (!snapshot.ok)
    throw new ReleaseEvidenceCollectionError("GIT_UNAVAILABLE", "Local Git snapshot failed");
  const source = snapshot.headSha;
  if (source === null)
    throw new ReleaseEvidenceCollectionError("GIT_UNAVAILABLE", "Local HEAD is unavailable");
  if (snapshot.branch !== "main")
    throw new ReleaseEvidenceCollectionError("SNAPSHOT_MISMATCH", "Live planning requires main");
  const origin = await ports.git.readOriginRepository(ports.forge.kind);
  if (origin !== ports.repository)
    throw new ReleaseEvidenceCollectionError(
      "REPOSITORY_MISMATCH",
      "Local origin does not match the requested repository",
    );

  if (!supportsReads(ports))
    throw new ReleaseEvidenceCollectionError(
      "FORGE_UNAVAILABLE",
      "Forge repository reads are unsupported",
    );
  const metadata = await ports.forge.readRepository();
  if (!metadata.ok) throw forgeError(metadata.reason);
  if (metadata.value.objectFormat !== snapshot.objectFormat)
    throw new ReleaseEvidenceCollectionError(
      "OBJECT_FORMAT_MISMATCH",
      "Forge and local Git object formats differ",
    );
  if (metadata.value.defaultBranch !== "main")
    throw new ReleaseEvidenceCollectionError(
      "SNAPSHOT_MISMATCH",
      "Forge default branch is not main",
    );

  return { snapshot, source };
}

async function readConfig(ports: ReleaseEvidenceCollectionPorts, source: string) {
  let config: ReturnType<typeof parseReleaseConfig>;
  try {
    config = parseReleaseConfig(await ports.git.readTrackedFile(source, releaseConfigPath));
  } catch (error) {
    if (error instanceof ReleaseGitReadError)
      throw new ReleaseEvidenceCollectionError(
        "GIT_UNAVAILABLE",
        "Local release configuration could not be read",
      );
    if (error instanceof Error)
      throw new ReleaseEvidenceCollectionError("CONFIG_INVALID", error.message);
    throw error;
  }

  return config;
}

interface PullIndex {
  readonly pulls: Map<number, NativePullRequestEvidence>;
  readonly landingOwners: Map<string, number>;
  readonly observations: Map<number, ForgePullRequestSummary>;
}
type ReleaseWindow = { readonly range: readonly string[]; readonly source: string };
function relevant(
  summary: ForgePullRequestSummary,
  observations: PullIndex["observations"],
  range: readonly string[],
  source: string,
): boolean {
  const observed = observations.get(summary.number);
  if (
    observed !== undefined &&
    (!samePullIdentity(observed, summary) || observed.landingSha !== summary.landingSha)
  )
    throw new ReleaseEvidenceCollectionError(
      "ASSOCIATION_AMBIGUOUS",
      "Conflicting native pull-request summaries",
    );
  observations.set(summary.number, summary);
  if (summary.landingSha !== undefined) {
    if (!isFullGitObjectId(summary.landingSha) || summary.landingSha.length !== source.length)
      throw new ReleaseEvidenceCollectionError(
        "ASSOCIATION_CONFLICT",
        "Malformed landing identity",
      );
    if (!range.includes(summary.landingSha)) return false;
  }

  return true;
}

async function observePull(
  summary: ForgePullRequestSummary,
  ports: ReleaseEvidenceCollectionPorts,
  window: ReleaseWindow,
  index: PullIndex,
) {
  const { observations } = index;
  const { range, source } = window;
  if (summary.state !== "merged") return;
  if (!relevant(summary, observations, range, source)) return;
  const detail = await ports.forge.readPullRequest(ports.repository, summary.number);
  if (!detail.ok) throw forgeError(detail.reason);
  const current = detail.value;
  if (
    !samePullIdentity(summary, current) ||
    (summary.landingSha !== undefined && summary.landingSha !== current.landing?.sha)
  )
    throw new ReleaseEvidenceCollectionError(
      "ASSOCIATION_AMBIGUOUS",
      `Conflicting immutable observations for pull request #${summary.number}`,
    );
  if (!inRange(current, summary, range)) return;
  recordPull(current, summary, ports, index, range);
}

function inRange(
  current: ForgePullRequest,
  summary: ForgePullRequestSummary,
  range: readonly string[],
): boolean {
  if (current.state !== "merged") return false;
  if (current.landing === null)
    throw new ReleaseEvidenceCollectionError(
      "ASSOCIATION_CONFLICT",
      `Merged pull request #${summary.number} has no native landing`,
    );
  const nativeLanding = current.landing;
  if (
    !isFullGitObjectId(nativeLanding.sha) ||
    !isFullGitObjectId(nativeLanding.tree) ||
    nativeLanding.parents.some((parent) => !isFullGitObjectId(parent)) ||
    new Set(nativeLanding.parents).size !== nativeLanding.parents.length
  )
    throw new ReleaseEvidenceCollectionError(
      "ASSOCIATION_CONFLICT",
      `Merged pull request #${summary.number} has a malformed native landing`,
    );
  if (!range.includes(nativeLanding.sha)) return false;

  return true;
}

// Source can return the opening base again after a synchronized squash. Only
// subtract the complete, independently observed first-parent segment. The
// planner still checks the remaining native footprint against Git base..head.
function completeSegment(
  pull: ForgePullRequest,
  range: readonly string[],
  segment: ReadonlySet<string>,
) {
  const synced = pull.originalCommits.filter((c) => segment.has(c.sha));
  if (synced.length !== segment.size || new Set(synced.map((c) => c.sha)).size !== segment.size)
    return false;
  return synced.every(
    (c) => c.parents.length === 1 && c.parents[0] === range[range.indexOf(c.sha) - 1],
  );
}

export function synchronizedSourcePull(
  pull: ForgePullRequest,
  range: readonly string[],
): ForgePullRequest {
  const landing = pull.landing;
  if (!landing || landing.parents.length !== 1 || pull.mergeBase?.sha !== pull.base.sha)
    return pull;
  const start = range.indexOf(pull.base.sha);
  const end = range.indexOf(landing.sha);
  if (start < 0 || end <= start + 1 || landing.parents[0] !== range[end - 1]) return pull;
  const segment = new Set(range.slice(start + 1, end));
  if (!completeSegment(pull, range, segment)) return pull;
  const sha = landing.parents[0]!;
  return {
    ...pull,
    mergeBase: { ...pull.mergeBase, sha },
    originalCommits: pull.originalCommits.filter((c) => !segment.has(c.sha)),
  };
}

function recordPull(
  current: ForgePullRequest,
  summary: ForgePullRequestSummary,
  ports: ReleaseEvidenceCollectionPorts,
  { pulls, landingOwners }: PullIndex,
  range: readonly string[],
) {
  let associated: NativePullRequestEvidence;
  try {
    const pull = ports.forge.kind === "source" ? synchronizedSourcePull(current, range) : current;
    associated = associateForgePullRequest(pull, ports.repository, range);
  } catch (error) {
    if (error instanceof ForgeAssociationError)
      throw new ReleaseEvidenceCollectionError(error.code, error.message);
    throw error;
  }
  const existing = pulls.get(summary.number);
  if (existing !== undefined && !sameJson(existing, associated))
    throw new ReleaseEvidenceCollectionError(
      "ASSOCIATION_AMBIGUOUS",
      `Conflicting pull request #${summary.number}`,
    );
  const landing = associated.landings[0];
  if (landing === undefined)
    throw new ReleaseEvidenceCollectionError(
      "ASSOCIATION_CONFLICT",
      `Pull request #${summary.number} has no landing`,
    );
  const owner = landingOwners.get(landing);
  if (owner !== undefined && owner !== summary.number)
    throw new ReleaseEvidenceCollectionError(
      "ASSOCIATION_AMBIGUOUS",
      `Landing ${landing} has multiple owners`,
    );
  landingOwners.set(landing, summary.number);
  pulls.set(summary.number, associated);
}

async function readPullPage(ports: ReleaseEvidenceCollectionPorts, pullCursor: string | undefined) {
  if (pullCursor !== undefined) checkedCursor(pullCursor, "pullRequestPage.cursor");
  const query: ForgePullRequestPageQuery = {
    repository: ports.repository,
    state: "closed",
    ...(pullCursor === undefined ? {} : { cursor: pullCursor }),
  };
  const result = await ports.forge.readPullRequestPage(query);
  if (!result.ok) throw forgeError(result.reason);

  return result;
}

async function collectPulls(
  ports: ReleaseEvidenceCollectionPorts,
  { source, range }: ReleaseWindow,
  pageLimit: number,
  recordLimit: number,
) {
  const pulls = new Map<number, NativePullRequestEvidence>();
  const landingOwners = new Map<string, number>();
  const observations = new Map<number, ForgePullRequestSummary>();
  const pullCursors = new Set<string>();
  let pullCursor: string | undefined;
  for (let page = 0; page < pageLimit; page++) {
    const result = await readPullPage(ports, pullCursor);
    for (const summary of result.value.items)
      await observePull(summary, ports, { range, source }, { pulls, landingOwners, observations });
    if (observations.size > recordLimit || pulls.size > recordLimit)
      throw new ReleaseEvidenceCollectionError(
        "FORGE_EVIDENCE_INVALID",
        "Forge pull-request collection is too large",
      );
    const next = checkedCursor(result.value.next, "pullRequestPage.next");
    if (next === null) break;
    pullCursor = advance(pullCursors, next, page, pageLimit);
  }

  return pulls;
}

function collectionDate(ports: ReleaseEvidenceCollectionPorts) {
  const now = ports.clock.now();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new ReleaseEvidenceCollectionError("EVIDENCE_INVALID", "Collection clock is invalid");

  return now;
}

async function resolveRange(
  ports: ReleaseEvidenceCollectionPorts,
  source: string,
  snapshot: Awaited<ReturnType<typeof readSnapshot>>["snapshot"],
  publishedReleases: ReleasePlanEvidence["publishedReleases"],
) {
  const config = await readConfig(ports, source);
  let resolution: ReleaseRangeResolution;
  try {
    resolution = await resolveReleaseRange(
      { git: ports.git, source: source, tags: snapshot.tags, format: snapshot.objectFormat },
      config,
      publishedReleases,
    );
  } catch (error) {
    if (error instanceof ReleaseGitReadError)
      throw new ReleaseEvidenceCollectionError(
        "GIT_UNAVAILABLE",
        "Local Git range could not be read",
      );
    throw error;
  }
  if (resolution.blockers.length > 0) {
    const code = resolution.blockers[0] ?? "EVIDENCE_INVALID";
    throw new ReleaseEvidenceCollectionError(code, "Release range could not be resolved");
  }
  return resolution.range;
}

export async function collectReleaseEvidence(
  ports: ReleaseEvidenceCollectionPorts,
): Promise<ReleasePlanEvidence> {
  if (ports.forge.kind !== "source" && ports.forge.kind !== "github" && ports.forge.kind !== "ado")
    throw new ReleaseEvidenceCollectionError("FORGE_UNAVAILABLE", "Forge provider is unsupported");
  const pageLimit = positiveLimit(ports.limits?.pages, defaultMaximumPages);
  const recordLimit = positiveLimit(ports.limits?.records, defaultMaximumRecords);
  const { snapshot, source } = await readSnapshot(ports);
  const verify = async () => {
    if (ports.forge.verifySnapshot) {
      const verified = await ports.forge.verifySnapshot(source, snapshot.tags);
      if (!verified.ok) throw forgeError(verified.reason);
      if (!verified.value)
        throw new ReleaseEvidenceCollectionError("SNAPSHOT_MISMATCH", "Native refs changed");
    }
  };
  await verify();
  const publishedReleases =
    ports.forge.kind === "ado" ? [] : await collectPublishedReleases(ports, pageLimit, recordLimit);

  const range = await resolveRange(ports, source, snapshot, publishedReleases);
  const pulls = await collectPulls(ports, { source, range }, pageLimit, recordLimit);
  await verify();
  const now = collectionDate(ports);
  const pullRequests = [...pulls.values()].toSorted((left, right) => left.number - right.number);
  return {
    schema: 1,
    repository: ports.repository,
    provider: ports.forge.kind,
    releaseBranch: "main",
    producer: source,
    source,
    date: now.toISOString().slice(0, 10),
    publishedReleases,
    pullRequests,
  };
}
