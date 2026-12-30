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

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function samePullIdentity(summary: ForgePullRequestSummary, detail: ForgePullRequest): boolean {
  return (
    summary.number === detail.number &&
    summary.state === detail.state &&
    summary.draft === detail.draft &&
    summary.author === detail.author &&
    summary.base.repository === detail.base.repository &&
    summary.base.kind === detail.base.kind &&
    summary.base.name === detail.base.name &&
    summary.base.sha === detail.base.sha &&
    summary.head.repository === detail.head.repository &&
    summary.head.kind === detail.head.kind &&
    summary.head.name === detail.head.name &&
    summary.head.sha === detail.head.sha
  );
}

export async function collectReleaseEvidence(
  ports: ReleaseEvidenceCollectionPorts,
): Promise<ReleasePlanEvidence> {
  const pageLimit = positiveLimit(ports.limits?.pages, defaultMaximumPages);
  const recordLimit = positiveLimit(ports.limits?.records, defaultMaximumRecords);
  const snapshot = await ports.git.readSnapshot();
  if (!snapshot.ok)
    throw new ReleaseEvidenceCollectionError("GIT_UNAVAILABLE", "Local Git snapshot failed");
  const source = snapshot.headSha;
  if (source === null)
    throw new ReleaseEvidenceCollectionError("GIT_UNAVAILABLE", "Local HEAD is unavailable");
  if (snapshot.branch !== "main")
    throw new ReleaseEvidenceCollectionError("SNAPSHOT_MISMATCH", "Live planning requires main");
  const origin = await ports.git.readOriginRepository();
  if (origin !== ports.repository)
    throw new ReleaseEvidenceCollectionError(
      "REPOSITORY_MISMATCH",
      "Local origin does not match the requested repository",
    );

  const metadata = await ports.forge.readRepository();
  if (!metadata.ok) throw forgeError(metadata.reason);
  if (
    !ports.forge.supported ||
    !ports.forge.capabilities.readRepository ||
    !ports.forge.capabilities.readPullRequests ||
    !ports.forge.capabilities.readCommits ||
    !ports.forge.capabilities.readReleases
  )
    throw new ReleaseEvidenceCollectionError(
      "FORGE_UNAVAILABLE",
      "Forge repository reads are unsupported",
    );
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
    for (const release of result.value.items) {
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
    if (releases.size > recordLimit)
      throw new ReleaseEvidenceCollectionError(
        "FORGE_EVIDENCE_INVALID",
        "Forge release collection is too large",
      );
    const next = checkedCursor(result.value.next, "releasePage.next");
    if (next === null) break;
    if (releaseCursors.has(next)) throw paginationError();
    releaseCursors.add(next);
    releaseCursor = next;
    if (page === pageLimit - 1) throw paginationError();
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

  let resolution: ReleaseRangeResolution;
  try {
    resolution = await resolveReleaseRange(
      { git: ports.git },
      source,
      snapshot.tags,
      config,
      publishedReleases,
      snapshot.objectFormat,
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
  const range = resolution.range;

  const pulls = new Map<number, NativePullRequestEvidence>();
  const landingOwners = new Map<string, number>();
  const observations = new Map<number, ForgePullRequestSummary>();
  const pullCursors = new Set<string>();
  let pullCursor: string | undefined;
  for (let page = 0; page < pageLimit; page++) {
    if (pullCursor !== undefined) checkedCursor(pullCursor, "pullRequestPage.cursor");
    const query: ForgePullRequestPageQuery = {
      repository: ports.repository,
      state: "closed",
      ...(pullCursor === undefined ? {} : { cursor: pullCursor }),
    };
    const result = await ports.forge.readPullRequestPage(query);
    if (!result.ok) throw forgeError(result.reason);
    for (const summary of result.value.items) {
      if (summary.state !== "merged") continue;
      const detail = await ports.forge.readPullRequest(ports.repository, summary.number);
      if (!detail.ok) throw forgeError(detail.reason);
      const current = detail.value;
      if (!samePullIdentity(summary, current))
        throw new ReleaseEvidenceCollectionError(
          "ASSOCIATION_AMBIGUOUS",
          `Conflicting immutable observations for pull request #${summary.number}`,
        );
      const observed = observations.get(summary.number);
      if (observed !== undefined && !samePullIdentity(observed, current))
        throw new ReleaseEvidenceCollectionError(
          "ASSOCIATION_AMBIGUOUS",
          `Conflicting immutable observations for pull request #${summary.number}`,
        );
      observations.set(summary.number, summary);
      if (current.state !== "merged") continue;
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
      if (!range.includes(nativeLanding.sha)) continue;

      let associated: NativePullRequestEvidence;
      try {
        associated = associateForgePullRequest(current, ports.repository);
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
    if (observations.size > recordLimit || pulls.size > recordLimit)
      throw new ReleaseEvidenceCollectionError(
        "FORGE_EVIDENCE_INVALID",
        "Forge pull-request collection is too large",
      );
    const next = checkedCursor(result.value.next, "pullRequestPage.next");
    if (next === null) break;
    if (pullCursors.has(next)) throw paginationError();
    pullCursors.add(next);
    pullCursor = next;
    if (page === pageLimit - 1) throw paginationError();
  }

  const now = ports.clock.now();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new ReleaseEvidenceCollectionError("EVIDENCE_INVALID", "Collection clock is invalid");
  const pullRequests = [...pulls.values()].toSorted((left, right) => left.number - right.number);
  return {
    schema: 1,
    repository: ports.repository,
    provider: "source",
    releaseBranch: "main",
    producer: source,
    source,
    date: now.toISOString().slice(0, 10),
    publishedReleases,
    pullRequests,
  };
}
