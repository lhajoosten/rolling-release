import type { OriginalSubject } from "../domain/release-plan/normalization.ts";
export interface CommitSubjectNormalizer {
  normalize(
    input: OriginalSubject,
    provider: string,
    model: string,
    controller: AbortController,
  ): Promise<unknown>;
}

export interface DraftSummaryCandidate {
  readonly id: number;
  readonly section: string;
  readonly breaking: boolean;
  readonly text: string;
}

export interface DraftSummarySelector {
  select(
    candidates: readonly DraftSummaryCandidate[],
    provider: string,
    model: string,
    controller: AbortController,
  ): Promise<unknown>;
}
