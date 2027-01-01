import { isFullGitObjectId } from "../git/object-id.ts";
import type { BlockerCode } from "../doctor/model.ts";
import {
  runtimeReferences,
  sourceReferences,
  uniqueSourceReferences,
  validateSourceLock,
} from "../doctor/pin.ts";
import { parseReleaseConfig } from "../config/release-config.ts";
import { compareVersions, parseStableVersion } from "../release-plan/planner.ts";

export interface ConsumerReport {
  readonly repository: string;
  readonly status: "green" | "blocked";
  readonly blockers: readonly BlockerCode[];
  readonly pin: {
    readonly commitSha: string | null;
    readonly lockConsistent: boolean;
    readonly reachable: boolean;
  } | null;
}

export interface ConsumerCollection {
  readonly schemaVersion: 1;
  readonly command: "migrate";
  readonly mode: "read-only";
  readonly live: "not-performed";
  readonly consumers: readonly ConsumerReport[];
}

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function strings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const item of value) {
    const parsed = text(item);
    if (parsed === null) return null;
    result.push(parsed);
  }
  return result;
}

function boolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function consumerIdentity(consumer: Record<string, unknown>) {
  const repository = text(consumer.repository),
    checkoutHead = consumer.checkoutHead,
    manifestFiles = strings(consumer.manifestFiles);
  const legacyReview = boolean(consumer.legacyReviewRecordPresent);
  if (
    !repository ||
    !repositoryPattern.test(repository) ||
    !isFullGitObjectId(checkoutHead) ||
    !manifestFiles?.length ||
    legacyReview === null
  )
    return null;
  return { repository, checkoutHead, legacyReview };
}

function isTag(tag: string) {
  return tag.startsWith("v") && parseStableVersion(tag.slice(1)) !== null;
}

function consumerBaseline(consumer: Record<string, unknown>) {
  const stableTags = strings(consumer.stableTags);
  const expectedLatestTag =
    consumer.expectedLatestTag === null ? null : text(consumer.expectedLatestTag);
  const config = consumer.config === null ? null : text(consumer.config);
  if (
    !stableTags ||
    !stableTags.every(isTag) ||
    (consumer.expectedLatestTag !== null && (!expectedLatestTag || !isTag(expectedLatestTag))) ||
    (config === null && consumer.config !== null)
  )
    return null;
  return { stableTags, expectedLatestTag, config };
}

function parseConsumer(item: unknown) {
  const consumer = record(item);
  if (!consumer) return null;
  const identity = consumerIdentity(consumer),
    baseline = consumerBaseline(consumer);
  if (!identity || !baseline) return null;
  const sourceLock = consumer.sourceLock === null ? null : text(consumer.sourceLock);
  const sourceWorkflow = text(consumer.sourceWorkflow);
  const pinReachable =
    consumer.pinReachable === undefined ? undefined : boolean(consumer.pinReachable);
  if (
    (sourceLock === null && consumer.sourceLock !== null) ||
    sourceWorkflow === null ||
    pinReachable === null
  )
    return null;
  return { ...identity, ...baseline, sourceLock, sourceWorkflow, pinReachable };
}
type Consumer = NonNullable<ReturnType<typeof parseConsumer>>;
function checkBaseline(
  { config, expectedLatestTag, stableTags, checkoutHead }: Consumer,
  blockers: Set<BlockerCode>,
) {
  let startSha: string | undefined;
  if (config !== null) {
    try {
      startSha = parseReleaseConfig(config).startSha;
    } catch {
      blockers.add("CONFIG_INVALID");
    }
  }
  if (expectedLatestTag === null) {
    if (stableTags.length !== 0 || startSha === undefined) blockers.add("BASELINE_MISSING");
    else if (startSha.length !== checkoutHead.length || startSha === checkoutHead)
      blockers.add("BASELINE_EVIDENCE_CONFLICT");
  } else if (
    !stableTags.includes(expectedLatestTag) ||
    stableTags.some((tag) => {
      const current = parseStableVersion(tag.slice(1));
      const expected = parseStableVersion(expectedLatestTag.slice(1));
      return current === null || expected === null || compareVersions(current, expected) > 0;
    })
  ) {
    blockers.add("BASELINE_EVIDENCE_CONFLICT");
  }
}

function checkWorkflow(
  { sourceWorkflow, sourceLock, pinReachable }: Consumer,
  blockers: Set<BlockerCode>,
) {
  const workflow = { path: ".source/workflows/rolling-release.ts", content: sourceWorkflow };
  const references = uniqueSourceReferences(sourceReferences([workflow]));
  const reference = references[0];
  if (!reference) {
    blockers.add("PIN_MISSING");
    return null;
  }
  if (references.length !== 1) {
    blockers.add("PIN_AMBIGUOUS");
    return null;
  }
  const revisions = runtimeReferences(workflow);
  const runtimeMismatch =
    revisions.length === 0 || revisions.some((commitSha) => commitSha !== reference.commitSha);
  if (runtimeMismatch) blockers.add("PIN_RUNTIME_MISMATCH");
  const lock = validateSourceLock(sourceLock ?? null, reference.repository, reference.commitSha);
  if (!lock.consistent) blockers.add("PIN_LOCK_MISMATCH");
  const reachable = pinReachable === true;
  if (!reachable) blockers.add("PIN_UNAVAILABLE");
  return {
    commitSha: reference.commitSha,
    lockConsistent: lock.consistent,
    reachable,
  };
}
export function qualifyCapturedConsumers(value: unknown): ConsumerCollection | null {
  const data = record(value);
  if (data === null || data.schema !== 1 || !Array.isArray(data.consumers)) return null;
  if (data.consumers.length === 0) return null;
  const consumers: ConsumerReport[] = [];
  const repositories = new Set<string>();
  for (const item of data.consumers) {
    const parsed = parseConsumer(item);
    if (!parsed || repositories.has(parsed.repository)) return null;
    const { repository } = parsed;
    repositories.add(repository);
    const blockers = new Set<BlockerCode>();
    if (parsed.legacyReview) blockers.add("LEGACY_REVIEW_PRESENT");
    checkBaseline(parsed, blockers);
    const pin = checkWorkflow(parsed, blockers);
    consumers.push({
      repository,
      status: blockers.size === 0 ? "green" : "blocked",
      blockers: [...blockers].toSorted(),
      pin,
    });
  }
  return {
    schemaVersion: 1,
    command: "migrate",
    mode: "read-only",
    live: "not-performed",
    consumers,
  };
}
