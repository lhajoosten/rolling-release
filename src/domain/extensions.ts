import { createHash } from "node:crypto";
import { gitObjectFormat, isFullGitObjectId } from "./git/object-id.ts";
import { canonicalJson, compareVersions, parseStableVersion } from "./release-plan/planner.ts";
import { matchesTag, type PublishedReleasePublication } from "./release/publication.ts";

const sha = (bytes: string) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const digest = (input: unknown) => sha(canonicalJson(input));
const repository = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

// A captured claim is never authorization to use a project or implement a native writer.
export function discoveryGate(
  authorizedProject: string | null,
  proof: {
    readonly project: string;
    readonly identity: boolean;
    readonly permissions: boolean;
    readonly tag: boolean;
    readonly release: boolean;
  },
) {
  if (!authorizedProject || authorizedProject !== proof.project) return "PROJECT_UNAUTHORIZED";
  for (const key of ["identity", "permissions", "tag", "release"] as const)
    if (!Object.is(proof[key], true)) return "UNSUPPORTED_" + key.toUpperCase();
  return "NATIVE_QUALIFICATION_REQUIRED";
}

export interface BackfillReview {
  readonly source: string;
  readonly before: string;
  readonly after: string;
}
/** Prepare a changelog-only proposal. Review digests are supplied independently of historical text. */
export function backfill(source: string, current: string, append: string, review: BackfillReview) {
  if (
    !isFullGitObjectId(source) ||
    source !== review.source ||
    !append.trim() ||
    review.before === review.after
  )
    throw new Error("BACKFILL_CONFLICT");
  if (
    sha(current) === review.after &&
    current.endsWith(append) &&
    sha(current.slice(0, -append.length)) === review.before
  )
    return { status: "existing" } as const;
  const contents = current + append;
  if (sha(current) !== review.before || sha(contents) !== review.after)
    throw new Error("BACKFILL_CONFLICT");
  return {
    path: "CHANGELOG.md",
    source,
    before: review.before,
    after: review.after,
    contents,
  } as const;
}

export interface CandidatePlan {
  readonly stable: {
    readonly repository: string;
    readonly version: string;
    readonly target: string;
  };
  readonly version: string;
  readonly target: string;
  readonly planId: string;
}
function conflict(): never {
  throw new Error("CANDIDATE_CONFLICT");
}
function validSequence(sequence: number) {
  return Number.isSafeInteger(sequence) && sequence >= 1;
}

function describe(plan: CandidatePlan, sequence: number) {
  const { stable, version, target, planId } = plan;
  const previous = parseStableVersion(stable.version);
  const next = parseStableVersion(version);
  if (
    !previous ||
    !next ||
    compareVersions(next, previous) <= 0 ||
    !repository.test(stable.repository) ||
    !isFullGitObjectId(stable.target) ||
    gitObjectFormat(target) !== gitObjectFormat(stable.target) ||
    stable.target === target ||
    !/^sha256:[a-f0-9]{64}$/u.test(planId) ||
    !validSequence(sequence)
  )
    conflict();
  const record = {
    schema: 1,
    stable: { repository: stable.repository, version: stable.version, target: stable.target },
    version,
    target,
    planId,
    sequence,
    ref: "refs/tags/v" + version + "-rc." + sequence,
    stableAlias: false,
  } as const;
  return { ...record, id: digest(record) };
}
export type Candidate = ReturnType<typeof describe>;

/** A complete observed stream is required. A caller must still reserve the returned ref atomically. */
export function candidate(plan: CandidatePlan, history: readonly Candidate[]) {
  const seen = new Set<string>();
  let existing: Candidate | undefined;
  let sequence = 1;
  for (const prior of history.toSorted((a, b) => a.sequence - b.sequence)) {
    if (
      canonicalJson(prior) !== canonicalJson(describe(prior, sequence)) ||
      prior.version !== plan.version ||
      canonicalJson(prior.stable) !== canonicalJson(plan.stable) ||
      seen.has(prior.planId)
    )
      conflict();
    seen.add(prior.planId);
    if (prior.planId === plan.planId) {
      if (prior.target !== plan.target) conflict();
      existing = prior;
    }
    sequence++;
  }
  return existing ?? describe(plan, sequence);
}

/** Reconstruct from independently reviewed identity and a fresh stable observation. Never publish here. */
export function promote(observed: Candidate, reviewedId: string, current: CandidatePlan) {
  const expected = describe(current, observed.sequence);
  if (expected.id !== reviewedId || canonicalJson(observed) !== canonicalJson(expected)) conflict();
  return {
    version: current.version,
    target: current.target,
    candidateId: reviewedId,
    stableAlias: false,
  } as const;
}

/** Export only a successful, independently reconciled M5 result. Provider output is not a template. */
export function receipt(result: PublishedReleasePublication, audience: "public" | "operator") {
  const { release, tag } = result;
  if (
    result.status !== "published" ||
    !["operator", "public"].includes(audience) ||
    !repository.test(release.repository) ||
    !release.tag.startsWith("v") ||
    !parseStableVersion(release.tag.slice(1)) ||
    !Object.is(release.draft, false) ||
    !Object.is(release.prerelease, false) ||
    !matchesTag(
      { repository: release.repository, tag: release.tag, targetOid: release.targetOid },
      tag,
    )
  )
    throw new Error("RECEIPT_UNVERIFIED");
  const data = {
    schema: 1,
    audience,
    status: "published",
    tag: release.tag,
    target: release.targetOid,
    objectFormat: gitObjectFormat(release.targetOid),
    ...(audience === "operator"
      ? { repository: release.repository, tagObject: tag.objectSha }
      : {}),
  };
  return canonicalJson({
    ...data,
    id: digest({ data, repository: release.repository, tagObject: tag.objectSha }),
  });
}
