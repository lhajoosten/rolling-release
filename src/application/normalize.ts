import type { CommitSubjectNormalizer, DraftSummarySelector } from "../ports/normalizer.ts";
import {
  draftHighlightCandidates,
  draftSummaryPolicy,
  parseDraftSummaryReceipt,
  proposalDraftSummary,
} from "../domain/release-plan/draft-summary.ts";
import type {
  DraftSummaryReceipt,
  PlannedReleasePlan,
  ReleasePlanProvider,
} from "../domain/release-plan/model.ts";
import { parseReleasePlanEvidence } from "../domain/release-plan/evidence.ts";
import type { ReleasePlanPorts } from "../ports/release-plan.ts";
import {
  decodeNormalizations,
  identifier,
  subjectFacts,
  type FrozenSubject,
  type OriginalSubject,
} from "../domain/release-plan/normalization.ts";
import { planRelease } from "./plan-release.ts";

export interface NormalizationPolicy {
  readonly enabled: boolean;
  readonly authorized: boolean;
  readonly trusted: boolean;
  readonly execution: "local" | "hosted";
  readonly principal: string;
  readonly owner: string;
  readonly auth: "personal" | "byok" | "local";
  readonly provider: string;
  readonly model?: string;
  readonly budget: number;
  readonly timeoutMs: number;
}
function requireOwner(settings: NormalizationPolicy) {
  if (
    !settings.enabled ||
    !settings.authorized ||
    !settings.trusted ||
    !settings.principal ||
    settings.owner !== settings.principal ||
    !["byok", "personal", "local"].includes(settings.auth) ||
    (settings.execution !== "local" &&
      (settings.execution !== "hosted" || settings.auth !== "byok"))
  )
    throw new Error("NORMALIZATION_DENIED");
}
function requireModel(settings: NormalizationPolicy, model: string) {
  if (
    !identifier(settings.provider) ||
    !identifier(model) ||
    !Number.isSafeInteger(settings.timeoutMs) ||
    settings.timeoutMs < 1 ||
    settings.timeoutMs > 60000
  )
    throw new Error("NORMALIZATION_DENIED");
}
function originalForReview(
  plan: Extract<Awaited<ReturnType<typeof planRelease>>, { status: "blocked" }>,
) {
  const first = plan.blockers[0];
  const sha = first?.details?.commitSha;
  const original = first?.details?.subject;
  if (first?.code !== "CLASSIFICATION_UNKNOWN" || !sha || !original || !plan.objectFormat)
    throw new Error("PLAN_BLOCKED");
  return { sha, original, objectFormat: plan.objectFormat };
}
/** Host configuration, never read from a PR. This use case returns review evidence and has no forge writer. */
export function normalizationSession(
  policy: NormalizationPolicy,
  create: () => CommitSubjectNormalizer,
) {
  const settings = Object.freeze({ ...policy });
  const pending = new Map<string, Promise<FrozenSubject>>();
  let remaining = settings.budget;
  const model = settings.model ?? "gpt-6-luna";
  async function request(
    input: OriginalSubject,
    provider: "source" | "github" | "ado",
    repository: string,
  ) {
    const controller = new AbortController();
    const timeout = Promise.withResolvers<never>();
    const timer = setTimeout(() => {
      timeout.reject(new Error("NORMALIZATION_TIMEOUT"));
      controller.abort();
    }, settings.timeoutMs);
    try {
      const result: unknown = await Promise.race([
        timeout.promise,
        create().normalize(input, settings.provider, model, controller),
      ]);
      const [record] = decodeNormalizations([
        {
          ...input,
          provider,
          repository,
          model,
          modelProvider: settings.provider,
          schema: 1,
          prompt: "rr-subject-v1",
          result,
        },
      ]);
      if (!record) throw new Error("SUBJECT_REVIEW_REQUIRED");
      Object.freeze(record.result);
      return Object.freeze(record);
    } catch (error) {
      return reportFailure(error);
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async prepare(ports: ReleasePlanPorts) {
      const plan = await planRelease(ports);
      if (plan.status !== "blocked") return null;
      const { sha, original, objectFormat } = originalForReview(plan);
      requireOwner(settings);
      requireModel(settings, model);
      subjectFacts(original);
      const key = JSON.stringify([plan.provider, plan.repository, objectFormat, sha, original]);
      const existing = pending.get(key);
      if (existing) return existing;
      if (!Number.isSafeInteger(remaining) || remaining <= 0)
        throw new Error("NORMALIZATION_DENIED");
      remaining--;
      const record = request({ sha, original, objectFormat }, plan.provider, plan.repository);
      pending.set(key, record);
      return record;
    },
  };
}

// External exception causes can contain provider configuration or private prompts.
function reportFailure(error: unknown): never {
  if (
    error instanceof Error &&
    ["NORMALIZATION_TIMEOUT", "MODEL_UNAVAILABLE"].includes(error.message)
  )
    throw new Error(error.message);
  throw new Error("SUBJECT_REVIEW_REQUIRED");
}

export interface DraftSummaryPolicy extends NormalizationPolicy {
  readonly repository: string;
  readonly forge: ReleasePlanProvider;
  readonly model: string;
}

/** Prepare an optional presentation receipt for independent review and retention. */
export function draftSummarySession(
  policy: DraftSummaryPolicy,
  create: () => DraftSummarySelector,
) {
  const settings = Object.freeze({ ...policy });
  const pending = new Map<string, Promise<DraftSummaryReceipt>>();
  let remaining = settings.budget;

  async function request(
    plan: PlannedReleasePlan,
    candidates: ReturnType<typeof draftHighlightCandidates>,
  ): Promise<DraftSummaryReceipt> {
    const fallback: DraftSummaryReceipt = {
      schema: 1,
      policy: draftSummaryPolicy,
      planDigest: plan.digest,
      modelProvider: settings.provider,
      model: settings.model,
      selected: [],
    };
    const controller = new AbortController();
    const timeout = Promise.withResolvers<null>();
    const timer = setTimeout(() => {
      timeout.resolve(null);
      controller.abort();
    }, settings.timeoutMs);
    try {
      const result = await Promise.race([
        timeout.promise,
        create().select(candidates, settings.provider, settings.model, controller),
      ]);
      if (
        typeof result !== "object" ||
        result === null ||
        Array.isArray(result) ||
        Object.keys(result).length !== 1 ||
        !Object.hasOwn(result, "selected")
      )
        return fallback;
      const receipt = parseDraftSummaryReceipt({ ...fallback, ...result });
      return proposalDraftSummary(plan, receipt).receipt ?? fallback;
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async prepare(ports: ReleasePlanPorts): Promise<DraftSummaryReceipt | undefined> {
      const evidenceRead = Promise.resolve().then(() => ports.readEvidence());
      const plan = await planRelease({ ...ports, readEvidence: () => evidenceRead });
      if (
        plan.status !== "planned" ||
        plan.repository !== settings.repository ||
        plan.provider !== settings.forge
      )
        return undefined;
      const { draftSummary } = parseReleasePlanEvidence(await evidenceRead);
      if (draftSummary !== undefined) return proposalDraftSummary(plan, draftSummary).receipt;

      const existing = pending.get(plan.digest);
      if (existing) return existing;
      try {
        requireOwner(settings);
        requireModel(settings, settings.model);
      } catch {
        return undefined;
      }
      const candidates = draftHighlightCandidates(plan.changes);
      if (!Number.isSafeInteger(remaining) || remaining <= 0 || !candidates.length)
        return undefined;
      remaining--;
      const receipt = request(plan, candidates);
      pending.set(plan.digest, receipt);
      return receipt;
    },
  };
}
