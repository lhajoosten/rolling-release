import { createHmac, timingSafeEqual } from "node:crypto";
import { object, repoName, sha } from "../controller/remote.ts";

export interface Merge {
  repository: string;
  repositoryId: number;
  installationId: number;
  pullNumber: number;
  landing: string;
}

export function matchesSignature(payload: Buffer, secret: string, header: string) {
  if (!/^sha256=[a-f0-9]{64}$/u.test(header)) return false;
  const expected = createHmac("sha256", secret).update(payload).digest();
  return timingSafeEqual(expected, Buffer.from(header.slice(7), "hex"));
}

export function positiveId(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Invalid GitHub identifier.");
  }
  return value;
}

export function mergedPull(event: unknown): Merge | null {
  const payload = object(event);
  if (payload.action !== "closed") return null;
  const pull = object(payload.pull_request);
  if (pull.merged !== true) return null;
  const base = object(pull.base);
  const repo = object(payload.repository);
  if (base.ref !== "main" || repo.default_branch !== "main") return null;

  const repositoryId = positiveId(repo.id);
  if (object(base.repo).id !== repositoryId) throw new Error("Mismatched base repository.");
  return {
    repository: repoName(repo.full_name),
    repositoryId,
    installationId: positiveId(object(payload.installation).id),
    pullNumber: positiveId(pull.number),
    landing: sha(pull.merge_commit_sha),
  };
}
