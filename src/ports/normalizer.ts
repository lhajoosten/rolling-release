import type { OriginalSubject } from "../domain/release-plan/normalization.ts";
export interface CommitSubjectNormalizer {
  normalize(
    input: OriginalSubject,
    provider: string,
    model: string,
    controller: AbortController,
  ): Promise<unknown>;
}
