import type { CommitSubjectNormalizer } from "../ports/normalizer.ts";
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
