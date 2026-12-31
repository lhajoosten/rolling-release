import { createHash } from "node:crypto";

import { parseReleaseConfig } from "../domain/config/release-config.ts";
import { compareVersions, parseStableVersion } from "../domain/release-plan/planner.ts";
import { parseUniqueJson } from "../domain/config/unique-json.ts";
import { associateForgePullRequest, ForgeAssociationError } from "../domain/forge/association.ts";
import {
  gitObjectFormat,
  isFullGitObjectId,
  type GitObjectFormat,
} from "../domain/git/object-id.ts";
import {
  makeMigrationBlocker,
  type LegacyCommitMapping,
  type LegacyLandingMapping,
  type LegacyReview,
  type LegacyProposalObservation,
  type MigrationBaseline,
  type MigrationBlockerCode,
  type MigrationReport,
} from "../domain/migration/model.ts";
import {
  parseLegacyMappings,
  parseLegacyObservation,
  parseLegacyReview,
} from "../domain/migration/validation.ts";
import type { ReleasePlanProvider } from "../domain/release-plan/model.ts";
import type { ForgePullRequest } from "../domain/forge/model.ts";
import type { ForgeContractPort } from "../ports/forge.ts";
import type { WorkspacePort } from "../ports/doctor.ts";
import type { ReleaseGitCommit, ReleasePlanGitPort } from "../ports/release-plan.ts";
import { collectPublishedReleases } from "./collect-release-evidence.ts";
import { ReleaseEvidenceCollectionError } from "../domain/release-plan/evidence.ts";
import { resolveReleaseRange } from "./plan-release.ts";

export interface MigrationPorts {
  readonly repository: string;
  readonly provider: ReleasePlanProvider;
  readonly git: ReleasePlanGitPort;
  readonly workspace: WorkspacePort;
  readonly forge: ForgeContractPort;
  readonly startSha?: string | undefined;
  readonly mappings?: unknown;
  readonly observation?: unknown;
  readonly proposalNumber?: number | undefined;
}

function sha256(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function blocked(
  repository: string,
  code: MigrationBlockerCode,
  safeAction = "Keep the prior read-only configuration and obtain reviewed evidence.",
): MigrationReport {
  return {
    schemaVersion: 1,
    command: "migrate",
    mode: "read-only",
    repository,
    status: "blocked",
    baseline: null,
    mappings: [],
    historicalChangelog: null,
    blockers: [makeMigrationBlocker(code)],
    safeAction,
  };
}

function pending(
  repository: string,
  state: "pending" | "retired",
  safeAction: string,
): MigrationReport {
  return {
    schemaVersion: 1,
    command: "migrate",
    mode: "read-only",
    repository,
    status: state,
    baseline: null,
    mappings: [],
    historicalChangelog: null,
    blockers: [],
    safeAction,
  };
}

function sameCommit(
  git: ReleaseGitCommit | null,
  expected: LegacyCommitMapping,
  format: GitObjectFormat,
): boolean {
  return (
    git !== null &&
    git.sha === expected.sha &&
    gitObjectFormat(git.sha) === format &&
    gitObjectFormat(git.tree) === format &&
    git.tree === expected.tree &&
    git.subject === expected.subject &&
    git.authorName === expected.authorName &&
    git.authorEmail === expected.authorEmail &&
    git.parents.length === expected.parents.length &&
    git.parents.every(
      (parent, index) => parent === expected.parents[index] && gitObjectFormat(parent) === format,
    )
  );
}

function sameOriginal(
  expected: LegacyCommitMapping,
  actual: {
    readonly sha: string;
    readonly subject: string;
    readonly gitAuthor: { readonly name: string; readonly email: string };
    readonly parents: readonly string[];
    readonly tree: string;
  },
): boolean {
  return (
    expected.sha === actual.sha &&
    expected.tree === actual.tree &&
    expected.subject === actual.subject &&
    expected.authorName === actual.gitAuthor.name &&
    expected.authorEmail === actual.gitAuthor.email &&
    expected.parents.length === actual.parents.length &&
    expected.parents.every((parent, index) => parent === actual.parents[index])
  );
}

type VerifiedSnapshot = Extract<
  Awaited<ReturnType<MigrationPorts["git"]["readSnapshot"]>>,
  { ok: true }
>;
interface Checkout {
  readonly ports: MigrationPorts;
  readonly snapshot: VerifiedSnapshot;
  readonly source: string;
  readonly format: GitObjectFormat;
}
interface Legacy {
  readonly review: LegacyReview | null;
  readonly releaseLanding: string | undefined;
}
type Config = ReturnType<typeof parseReleaseConfig>;
type Published = Awaited<ReturnType<typeof collectPublishedReleases>>;
type Association = ReturnType<typeof associateForgePullRequest>;
interface Owners {
  readonly originalOwners: Map<string, number>;
  readonly landingOwners: Map<string, number>;
}

async function readReview(checkout: Checkout) {
  const { ports, format } = checkout;
  let rawReview: string | null | undefined;
  try {
    rawReview = await ports.workspace.readLegacyReview?.();
  } catch {
    return blocked(ports.repository, "LEGACY_REVIEW_INVALID");
  }
  if (rawReview === null || rawReview === undefined) return { review: null, rawReview };
  let review: LegacyReview | null;
  try {
    review = parseLegacyReview(parseUniqueJson(rawReview));
  } catch {
    return blocked(ports.repository, "LEGACY_REVIEW_INVALID");
  }
  if (review === null) return blocked(ports.repository, "LEGACY_REVIEW_INVALID");
  if (review.repository !== ports.repository)
    return blocked(ports.repository, "REPOSITORY_MISMATCH");
  if (gitObjectFormat(review.source) !== format)
    return blocked(ports.repository, "OBJECT_FORMAT_MISMATCH");
  if (review.provider !== ports.provider)
    return blocked(ports.repository, "LEGACY_PROVIDER_MISMATCH");

  return { review, rawReview };
}

function checkObserved(
  ports: MigrationPorts,
  native: ForgePullRequest,
  observation: LegacyProposalObservation,
) {
  if (
    ["merged", "closed", "open"].includes(observation.state) &&
    native.state !== observation.state
  )
    return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");
  if (observation.head !== undefined && observation.head !== native.head.sha)
    return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");
  if (
    observation.landing !== undefined &&
    (native.landing === null || observation.landing !== native.landing.sha)
  )
    return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");

  return null;
}

async function nativeObservation(
  ports: MigrationPorts,
  proposalNumber: number,
  existing: LegacyProposalObservation | null,
) {
  let native: ForgePullRequest;
  let observation = existing;
  const result = await ports.forge.readPullRequest(ports.repository, proposalNumber);
  if (!result.ok) return blocked(ports.repository, "LEGACY_PROPOSAL_UNAVAILABLE");
  native = result.value;
  if (
    native.number !== proposalNumber ||
    native.base.repository !== ports.repository ||
    native.base.name !== "main"
  )
    return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");
  if (observation === null) {
    const state =
      native.state === "merged" ? "merged" : native.state === "open" ? "open" : "closed";
    observation = {
      state,
      head: native.head.sha,
      ...(native.landing === null ? {} : { landing: native.landing.sha }),
    };
  }

  return { native, observation };
}

async function observeLegacy(checkout: Checkout, review: LegacyReview | null) {
  const { ports, format } = checkout;
  const captured = capturedObservation(ports, format);
  if ("status" in captured) return captured;
  const { observation } = captured;
  if (ports.proposalNumber === undefined) {
    if (review && !observation) return blocked(ports.repository, "LEGACY_PROPOSAL_UNKNOWN");
    return { observation, releaseLanding: observation?.landing };
  }
  const result = await nativeObservation(ports, ports.proposalNumber, observation);
  if ("status" in result) return result;
  const conflict = checkObserved(ports, result.native, result.observation);
  if (conflict) return conflict;
  return {
    observation: result.observation,
    releaseLanding: result.observation.landing ?? result.native.landing?.sha,
  };
}

function capturedObservation(ports: MigrationPorts, format: GitObjectFormat) {
  const observation =
    ports.observation === undefined ? null : parseLegacyObservation(ports.observation);
  if (ports.observation !== undefined && observation === null)
    return blocked(ports.repository, "LEGACY_MAPPING_INVALID");
  if (
    (observation?.head !== undefined && gitObjectFormat(observation.head) !== format) ||
    (observation?.landing !== undefined && gitObjectFormat(observation.landing) !== format)
  )
    return blocked(ports.repository, "OBJECT_FORMAT_MISMATCH");
  return { observation };
}

async function verifyLegacyLanding(
  checkout: Checkout,
  review: LegacyReview,
  observation: LegacyProposalObservation | null,
  releaseLanding: string | undefined,
  rawReview: string | null | undefined,
) {
  const { ports, source, snapshot } = checkout;
  if (observation === null) return blocked(ports.repository, "LEGACY_PROPOSAL_UNKNOWN");
  if (
    observation.published === false ||
    releaseLanding === undefined ||
    !snapshot.tags.some(
      (tag) => tag.name === `v${review.version}` && tag.commitSha === releaseLanding,
    )
  )
    return blocked(ports.repository, "LEGACY_PUBLICATION_MISSING");
  const landed = await ports.git.readCommit(releaseLanding);
  if (
    landed === null ||
    landed.parents[0] !== review.source ||
    !(await ports.git.isAncestor(releaseLanding, source)) ||
    (await ports.git.readTrackedFile(releaseLanding, ".rolling-release/review.json")) !== rawReview
  )
    return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");

  return null;
}

function reviewVersion(ports: MigrationPorts, review: LegacyReview) {
  if (review.previousVersion !== null) {
    const previous = parseStableVersion(review.previousVersion);
    const current = parseStableVersion(review.version);
    if (previous === null || current === null || compareVersions(previous, current) >= 0)
      return blocked(ports.repository, "LEGACY_BASELINE_CONFLICT");
  }

  return null;
}

function legacyState(ports: MigrationPorts, state: LegacyProposalObservation["state"] | undefined) {
  if (state === "open" || state === "ready" || state === "approved")
    return pending(
      ports.repository,
      "pending",
      "Finish or safely retire the legacy proposal through the reviewed provider flow.",
    );
  if (state === "stale") return blocked(ports.repository, "LEGACY_PROPOSAL_STALE");
  if (state === "closed")
    return pending(
      ports.repository,
      "retired",
      "Keep the legacy proposal retired; do not reopen or retag history.",
    );
  return null;
}

async function reviewStatus(
  checkout: Checkout,
  review: LegacyReview,
  observation: LegacyProposalObservation | null,
  releaseLanding: string | undefined,
  rawReview: string | null | undefined,
) {
  const { ports, source } = checkout;
  const versionFailure = reviewVersion(ports, review);
  if (versionFailure) return versionFailure;
  const state = observation?.state;
  const decision = legacyState(ports, state);
  if (decision) return decision;
  if (state === "merged") {
    const landingFailure = await verifyLegacyLanding(
      checkout,
      review,
      observation,
      releaseLanding,
      rawReview,
    );
    if (landingFailure) return landingFailure;
  }
  if (state === undefined) return blocked(ports.repository, "LEGACY_PROPOSAL_UNKNOWN");
  if (review.source !== source && !(await ports.git.isAncestor(review.source, source)))
    return blocked(ports.repository, "SNAPSHOT_MISMATCH");

  return null;
}

async function publishedHistory(ports: MigrationPorts, { review, releaseLanding }: Legacy) {
  let publishedReleases: Awaited<ReturnType<typeof collectPublishedReleases>>;
  try {
    publishedReleases = await collectPublishedReleases(ports);
  } catch (error) {
    return blocked(
      ports.repository,
      error instanceof ReleaseEvidenceCollectionError ? error.code : "FORGE_UNAVAILABLE",
    );
  }
  if (
    review !== null &&
    !publishedReleases.some(
      (release) =>
        release.tag === `v${review.version}` &&
        !release.draft &&
        !release.prerelease &&
        release.targetOid === releaseLanding,
    )
  )
    return blocked(ports.repository, "LEGACY_PUBLICATION_MISSING");

  return { publishedReleases };
}

function mappingIndex(ports: MigrationPorts) {
  const parsedMappings = ports.mappings === undefined ? [] : parseLegacyMappings(ports.mappings);
  if (ports.mappings !== undefined && parsedMappings === null)
    return blocked(ports.repository, "LEGACY_MAPPING_INVALID");
  const mappingsByPull = new Map<number, LegacyLandingMapping>();
  for (const mapping of parsedMappings ?? []) {
    const existing = mappingsByPull.get(mapping.pullRequest);
    if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(mapping))
      return blocked(ports.repository, "LEGACY_MAPPING_INVALID");
    mappingsByPull.set(mapping.pullRequest, mapping);
  }
  const mappings = [...mappingsByPull.values()];
  const baselineMappings = mappings.filter((mapping) => mapping.baseline);
  if (baselineMappings.length > 1) return blocked(ports.repository, "LEGACY_BASELINE_AMBIGUOUS");

  return { mappings, baselineMappings };
}

async function checkPreviousTag(checkout: Checkout, review: LegacyReview | null) {
  const { ports, snapshot } = checkout;
  if (review !== null && review.previousVersion !== null) {
    const tagName = `v${review.previousVersion}`;
    const tag = snapshot.tags.find((candidate) => candidate.name === tagName);
    if (tag === undefined || tag.commitSha !== review.baseline)
      return blocked(ports.repository, "LEGACY_BASELINE_CONFLICT");
    if (!(await ports.git.isAncestor(review.baseline, review.source)))
      return blocked(ports.repository, "LEGACY_BASELINE_CONFLICT");
  }

  return null;
}

function configuredStart(ports: MigrationPorts, config: Config) {
  if (
    ports.startSha !== undefined &&
    config.startSha !== undefined &&
    ports.startSha !== config.startSha
  )
    return blocked(ports.repository, "LEGACY_BASELINE_CONFLICT");
  const startSha = ports.startSha ?? config.startSha;
  if (ports.startSha !== undefined && !isFullGitObjectId(ports.startSha))
    return blocked(ports.repository, "EVIDENCE_INVALID");

  return { startSha };
}

function missingBoundary(
  ports: MigrationPorts,
  baseline: MigrationBaseline | null,
  snapshot: VerifiedSnapshot,
) {
  if (baseline === null && snapshot.tags.every((tag) => !/^v\d+\./u.test(tag.name)))
    return blocked(ports.repository, "BASELINE_MISSING");

  return null;
}

function conflictsWithMapping(start: string | undefined, mapping: LegacyLandingMapping) {
  return start !== undefined && start !== mapping.base.sha;
}

async function chooseBoundary(
  checkout: Checkout,
  config: Config,
  baselineMappings: readonly LegacyLandingMapping[],
  { review, releaseLanding }: Legacy,
) {
  const { ports, snapshot } = checkout;
  const configured = configuredStart(ports, config);
  if ("status" in configured) return configured;
  let { startSha } = configured;
  let baseline: MigrationBaseline | null = null;
  const previousFailure = await checkPreviousTag(checkout, review);
  if (previousFailure) return previousFailure;
  if (review !== null && releaseLanding !== undefined) {
    if (baselineMappings.length !== 0)
      return blocked(ports.repository, "LEGACY_BASELINE_AMBIGUOUS");
    baseline = {
      kind: "stable-tag",
      reference: `v${review.version}`,
      commitSha: releaseLanding,
      version: review.version,
    };
  } else if (baselineMappings[0]) {
    const mapping = baselineMappings[0];
    if (conflictsWithMapping(startSha, mapping))
      return blocked(ports.repository, "LEGACY_BASELINE_CONFLICT");
    startSha = mapping.base.sha;
    baseline = {
      kind: "legacy-landing",
      reference: "PR#" + String(mapping.pullRequest),
      commitSha: startSha,
      version: null,
    };
  } else if (startSha !== undefined) {
    baseline = { kind: "start-sha", reference: startSha, commitSha: startSha, version: null };
  }
  const missing = missingBoundary(ports, baseline, snapshot);
  if (missing) return missing;
  return { baseline, startSha };
}

async function resolveBoundary(
  checkout: Checkout,
  config: Config,
  baselineMappings: readonly LegacyLandingMapping[],
  legacy: Legacy,
  publishedReleases: Published,
) {
  const { ports, snapshot, source, format } = checkout;
  const selected = await chooseBoundary(checkout, config, baselineMappings, legacy);
  if ("status" in selected) return selected;
  let { baseline } = selected;
  const { startSha } = selected;
  const resolutionConfig = { ...config, ...(startSha === undefined ? {} : { startSha }) };
  const resolution = await resolveReleaseRange(
    { git: ports.git, source, tags: snapshot.tags, format },
    resolutionConfig,
    publishedReleases,
  );
  if (resolution.blockers.length > 0) {
    const code = resolution.blockers[0] ?? "EVIDENCE_INVALID";
    return blocked(ports.repository, code);
  }
  if (resolution.baseline === null) return blocked(ports.repository, "BASELINE_MISSING");
  if (baseline !== null && resolution.baseline.commitSha !== baseline.commitSha)
    return blocked(ports.repository, "LEGACY_BASELINE_CONFLICT");
  if (baseline?.kind === "legacy-landing") {
    baseline = { ...baseline, commitSha: resolution.baseline.commitSha };
  } else {
    baseline = resolution.baseline;
  }
  const range = resolution.range;

  return { baseline, range };
}

function matchesNativeLanding(mapping: LegacyLandingMapping, pull: ForgePullRequest) {
  return !(
    mapping.landing.tree !== pull.landing?.tree ||
    mapping.landing.parents.length !== pull.landing.parents.length ||
    mapping.landing.parents.some((parent, index) => parent !== pull.landing?.parents[index])
  );
}

function matchLanding(
  ports: MigrationPorts,
  mapping: LegacyLandingMapping,
  associated: Association,
  pull: ForgePullRequest,
) {
  if (
    pull.number !== mapping.pullRequest ||
    mapping.base.sha !== associated.base.sha ||
    mapping.head.sha !== associated.head.sha ||
    mapping.head.tree !== associated.head.tree ||
    associated.landings.length !== 1 ||
    mapping.landing.sha !== associated.landings[0] ||
    !matchesNativeLanding(mapping, pull) ||
    mapping.originals.length !== associated.originalCommits.length
  )
    return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");

  return null;
}

function checkOwnership(
  ports: MigrationPorts,
  mapping: LegacyLandingMapping,
  associated: Association,
  { originalOwners, landingOwners }: Owners,
) {
  for (const original of mapping.originals) {
    const actual = associated.originalCommits.find((commit) => commit.sha === original.sha);
    if (actual === undefined || !sameOriginal(original, actual))
      return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");
    const owner = originalOwners.get(original.sha);
    if (owner !== undefined && owner !== mapping.pullRequest)
      return blocked(ports.repository, "ASSOCIATION_AMBIGUOUS");
    originalOwners.set(original.sha, mapping.pullRequest);
  }
  const landingOwner = landingOwners.get(mapping.landing.sha);
  if (landingOwner !== undefined && landingOwner !== mapping.pullRequest)
    return blocked(ports.repository, "ASSOCIATION_AMBIGUOUS");
  landingOwners.set(mapping.landing.sha, mapping.pullRequest);

  return null;
}

function checkTarget(
  checkout: Checkout,
  mapping: LegacyLandingMapping,
  associated: Association,
  baseline: MigrationBaseline,
) {
  const { ports, snapshot } = checkout;
  if (mapping.target === "main") {
    if (associated.base.ref !== "main") return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");
  } else {
    const tag = snapshot.tags.find((candidate) => candidate.name === mapping.target);
    if (tag === undefined || tag.commitSha !== mapping.landing.sha)
      return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");
  }
  if (mapping.baseline && mapping.base.sha !== baseline.commitSha)
    return blocked(ports.repository, "LEGACY_BASELINE_CONFLICT");

  return null;
}

async function checkMapping(
  checkout: Checkout,
  mapping: LegacyLandingMapping,
  baseline: MigrationBaseline,
  owners: Owners,
) {
  const { ports, format } = checkout;
  if (mapping.repository !== ports.repository)
    return blocked(ports.repository, "REPOSITORY_MISMATCH");
  const detail = await ports.forge.readPullRequest(ports.repository, mapping.pullRequest);
  if (!detail.ok) return blocked(ports.repository, "LEGACY_PROPOSAL_UNAVAILABLE");
  let associated: ReturnType<typeof associateForgePullRequest>;
  try {
    associated = associateForgePullRequest(detail.value, ports.repository);
  } catch (error) {
    if (error instanceof ForgeAssociationError) return blocked(ports.repository, error.code);
    throw error;
  }
  const mismatch = matchLanding(ports, mapping, associated, detail.value);
  if (mismatch) return mismatch;
  const ownership = checkOwnership(ports, mapping, associated, owners);
  if (ownership) return ownership;
  const target = checkTarget(checkout, mapping, associated, baseline);
  if (target) return target;
  const commits = [mapping.base, mapping.head, mapping.landing, ...mapping.originals];
  for (const expected of commits) {
    const actual = await ports.git.readCommit(expected.sha);
    if (!sameCommit(actual, expected, format))
      return blocked(ports.repository, "LEGACY_LANDING_MISSING");
  }

  return null;
}

async function checkMappings(
  checkout: Checkout,
  mappings: readonly LegacyLandingMapping[],
  baseline: MigrationBaseline,
  range: readonly string[],
) {
  const { ports } = checkout;
  if (mappings.some((mapping) => !range.includes(mapping.landing.sha)))
    return blocked(ports.repository, "LEGACY_LANDING_CONFLICT");
  const validated: LegacyLandingMapping[] = [];
  const originalOwners = new Map<string, number>();
  const landingOwners = new Map<string, number>();
  for (const mapping of mappings) {
    const failure = await checkMapping(checkout, mapping, baseline, {
      originalOwners,
      landingOwners,
    });
    if (failure) return failure;
    validated.push(mapping);
  }
  const covered = new Set(validated.map((mapping) => mapping.landing.sha));
  if (range.some((sha) => !covered.has(sha)))
    return blocked(ports.repository, "LEGACY_LANDING_MISSING");

  return { validated };
}

async function checkHistoricalFiles(
  ports: MigrationPorts,
  review: LegacyReview | null,
  releaseLanding: string | undefined,
) {
  if (review !== null && releaseLanding !== undefined) {
    for (const file of review.files) {
      const content = await ports.git.readTrackedFile(releaseLanding, file.path);
      if (content === null || sha256(content) !== file.sha256)
        return blocked(ports.repository, "LEGACY_CHANGELOG_CONFLICT");
    }
  }

  return null;
}

async function checkHistory(
  checkout: Checkout,
  { review, releaseLanding }: Legacy,
  baseline: MigrationBaseline,
  validated: LegacyLandingMapping[],
): Promise<MigrationReport> {
  const { ports, source, snapshot, format } = checkout;
  const historical = await ports.git.readTrackedFile(source, "CHANGELOG.md");
  if (historical === null) return blocked(ports.repository, "LEGACY_CHANGELOG_MISSING");
  const historicalDigest = sha256(historical);
  const invalidFiles = await checkHistoricalFiles(ports, review, releaseLanding);
  if (invalidFiles) return invalidFiles;
  const after = await ports.git.readSnapshot();
  if (
    !after.ok ||
    after.headSha !== source ||
    after.branch !== snapshot.branch ||
    after.objectFormat !== format ||
    JSON.stringify(after.tags) !== JSON.stringify(snapshot.tags)
  )
    return blocked(ports.repository, "SNAPSHOT_MISMATCH");
  return {
    schemaVersion: 1,
    command: "migrate",
    mode: "read-only",
    repository: ports.repository,
    status: "ready",
    baseline,
    mappings: validated.toSorted((left, right) => left.pullRequest - right.pullRequest),
    historicalChangelog: { sha256: historicalDigest, bytes: Buffer.byteLength(historical, "utf8") },
    blockers: [],
    safeAction:
      "Review this report and apply only through a reviewed PR; no refs, tags, releases, or historical evidence were changed.",
  };
}

export async function collectMigration(ports: MigrationPorts): Promise<MigrationReport> {
  const snapshot = await ports.git.readSnapshot();
  if (!snapshot.ok) return blocked(ports.repository, "GIT_UNAVAILABLE");
  const source = snapshot.headSha;
  if (source === null) return blocked(ports.repository, "GIT_UNAVAILABLE");
  if (snapshot.branch !== "main") return blocked(ports.repository, "SNAPSHOT_MISMATCH");
  const origin = await ports.git.readOriginRepository(ports.provider);
  if (origin !== ports.repository) return blocked(ports.repository, "REPOSITORY_MISMATCH");
  const format = snapshot.objectFormat;

  let config: ReturnType<typeof parseReleaseConfig>;
  try {
    config = parseReleaseConfig(await ports.workspace.readConfig());
  } catch {
    return blocked(ports.repository, "CONFIG_INVALID");
  }

  const checkout = { ports, source, snapshot, format };
  const legacy = await inspectLegacy(checkout);
  if ("status" in legacy) return legacy;
  return collectHistory(checkout, config, legacy);
}

async function inspectLegacy(checkout: Checkout) {
  const { ports } = checkout;
  const reviewed = await readReview(checkout);
  if ("status" in reviewed) return reviewed;
  const { review, rawReview } = reviewed;
  const observed = await observeLegacy(checkout, review);
  if ("status" in observed) return observed;
  const { observation, releaseLanding } = observed;
  if (review === null && observation !== null)
    return blocked(ports.repository, "LEGACY_REVIEW_MISSING");
  if (review !== null) {
    const status = await reviewStatus(checkout, review, observation, releaseLanding, rawReview);
    if (status) return status;
  }

  return { review, releaseLanding };
}

async function collectHistory(
  checkout: Checkout,
  config: Config,
  legacy: Legacy,
): Promise<MigrationReport> {
  const { ports } = checkout;
  const published = await publishedHistory(ports, legacy);
  if ("status" in published) return published;
  const { publishedReleases } = published;
  const indexed = mappingIndex(ports);
  if ("status" in indexed) return indexed;
  const { mappings, baselineMappings } = indexed;
  const boundary = await resolveBoundary(
    checkout,
    config,
    baselineMappings,
    legacy,
    publishedReleases,
  );
  if ("status" in boundary) return boundary;
  const { baseline, range } = boundary;
  const checked = await checkMappings(checkout, mappings, baseline, range);
  if ("status" in checked) return checked;
  const { validated } = checked;
  return checkHistory(checkout, legacy, baseline, validated);
}
