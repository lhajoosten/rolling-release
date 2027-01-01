import { repositoryIdentity } from "./identity.ts";
import { gitObjectFormat } from "../git/object-id.ts";
import { canonicalJson, parseConventionalSubject, isReleaseWrapper } from "./planner.ts";

import type { FrozenSubject } from "./model.ts";
export type { FrozenSubject, OriginalSubject } from "./model.ts";
function invalid(): never {
  throw new Error("SUBJECT_REVIEW_REQUIRED");
}
export function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/u.test(value);
}
function validateSummary(summary: string, original: string, known: RegExpExecArray | null) {
  if (
    !summary.trim() ||
    summary.trim() !== summary ||
    summary.length > 120 ||
    (!known && /[!:()]/u.test(original))
  )
    invalid();
}
// Only accept transformations whose meaning can be checked exactly. No new claim or inferred impact.
export function subjectFacts(original: string) {
  if (
    parseConventionalSubject(original) ||
    original.length > 180 ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(original)
  )
    invalid();
  const known =
    /^(feat|fix|perf|revert|docs|build|chore|ci|refactor|style|test)\(([a-z0-9][a-z0-9./_-]{0,39})\)(!)? *: *(\S.*)$/iu.exec(
      original,
    );
  const summary = known?.[4] ?? original;
  validateSummary(summary, original, known);
  return {
    type: known?.[1]?.toLowerCase(),
    scope: known?.[2],
    breaking: Boolean(known?.[3]),
    summary,
  };
}
export function renderSubject(frozen: FrozenSubject) {
  const { type, scope, breaking, summary } = frozen.result;
  return type + "(" + scope + ")" + (breaking ? "!" : "") + ": " + summary;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return Object.fromEntries(Object.entries(value));
}
function identity(raw: Record<string, unknown>) {
  const { sha, original, repository, provider, model, modelProvider } = raw;
  const objectFormat = gitObjectFormat(sha);
  if (
    !objectFormat ||
    typeof sha !== "string" ||
    typeof original !== "string" ||
    (provider !== "source" && provider !== "github" && provider !== "ado") ||
    !repositoryIdentity(repository, provider) ||
    !identifier(model) ||
    !identifier(modelProvider)
  )
    invalid();
  return { sha, original, repository, provider, model, modelProvider, objectFormat } as const;
}
function classification(raw: Record<string, unknown>, original: string) {
  const facts = subjectFacts(original);
  const { type, scope } = object(raw.result);
  if (
    typeof type !== "string" ||
    !/^[a-z]+$/u.test(type) ||
    typeof scope !== "string" ||
    !/^[a-z0-9][a-z0-9./_-]{0,39}$/u.test(scope) ||
    (facts.type !== undefined && type !== facts.type) ||
    (facts.scope !== undefined && scope !== facts.scope)
  )
    invalid();
  return { facts, type, scope };
}
function decode(value: unknown): FrozenSubject {
  const raw = object(value);
  const { sha, original, repository, provider, model, modelProvider, objectFormat } = identity(raw);
  const { facts, type, scope } = classification(raw, original);
  const record: FrozenSubject = {
    schema: 1,
    prompt: "rr-subject-v1",
    repository,
    provider,
    model,
    modelProvider,
    sha,
    objectFormat,
    original,
    result: {
      sha,
      type,
      scope,
      status: "normalized",
      breaking: facts.breaking,
      summary: facts.summary,
    },
  };
  const title = renderSubject(record);
  if (
    title.length > 160 ||
    !parseConventionalSubject(title) ||
    isReleaseWrapper(title) ||
    canonicalJson(raw) !== canonicalJson(record)
  )
    invalid();
  return record;
}
export function decodeNormalizations(value: unknown): readonly FrozenSubject[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1000) invalid();
  const records = value.map(decode);
  if (new Set(records.map((r) => r.sha)).size !== records.length) invalid();
  return records.toSorted((a, b) => (a.sha < b.sha ? -1 : 1));
}
