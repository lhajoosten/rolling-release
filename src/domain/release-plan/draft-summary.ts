import { identifier } from "./normalization.ts";
import { englishList, parseConventionalSubject } from "./planner.ts";
import type { DraftSummaryReceipt, PlannedReleasePlan, ReleasePlanChange } from "./model.ts";

export const draftSummaryPolicy = "rr-draft-highlights-v1";
export const maxDraftHighlights = 3;

function selectedIds(value: unknown): readonly number[] | null {
  if (!Array.isArray(value) || value.length > maxDraftHighlights) return null;
  const ids: unknown[] = Array.from(value);
  if (
    !ids.every((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0)
  )
    return null;
  if (new Set(ids).size !== ids.length) return null;
  return ids;
}

export function parseDraftSummaryReceipt(value: unknown): DraftSummaryReceipt | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return parseDraftSummaryFields(Object.fromEntries(Object.entries(value)));
}

function parseDraftSummaryFields(data: Record<string, unknown>): DraftSummaryReceipt | undefined {
  const { schema, policy, planDigest, modelProvider, model, selected } = data;
  const ids = selectedIds(selected);
  if (
    Object.keys(data).length !== 6 ||
    schema !== 1 ||
    policy !== draftSummaryPolicy ||
    typeof planDigest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(planDigest) ||
    !identifier(modelProvider) ||
    !identifier(model) ||
    !ids
  )
    return undefined;
  return { schema, policy, planDigest, modelProvider, model, selected: ids };
}

export function draftHighlightCandidates(changes: readonly ReleasePlanChange[]) {
  // Avoid sending partial sets, excessively long descriptions or active links and mentions.
  if (changes.length > 64) return [];
  return changes.flatMap((change, index) => {
    const text = parseConventionalSubject(change.subject)?.description;
    return text !== undefined &&
      text.length <= 120 &&
      text.isWellFormed() &&
      !/[\p{C}\p{Zl}\p{Zp}@]|:\/\/|\bwww\./iu.test(text)
      ? [{ id: index + 1, section: change.section, breaking: change.breaking, text }]
      : [];
  });
}

export function proposalDraftSummary(
  plan: PlannedReleasePlan,
  receipt: DraftSummaryReceipt | null | undefined,
): { readonly receipt?: DraftSummaryReceipt; readonly text?: string } {
  if (receipt?.planDigest !== plan.digest) return {};
  const candidates = new Map(
    draftHighlightCandidates(plan.changes).map((change) => [change.id, change.text]),
  );
  const descriptions = receipt.selected.map((id) => candidates.get(id));
  if (!descriptions.every((text) => text !== undefined)) return {};
  return {
    receipt,
    ...(descriptions.length
      ? {
          text:
            "Highlights include " + englishList(descriptions.map((text) => "“" + text + "”")) + ".",
        }
      : {}),
  };
}
