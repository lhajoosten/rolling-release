import { isFullGitObjectId } from "../git/object-id.ts";
import type { BranchRuleReport, ProviderMetadataReport, TagRuleReport } from "./model.ts";

export interface RepositoryMetadata extends ProviderMetadataReport {
  readonly branches: readonly string[];
}

export interface ReleaseSummary {
  readonly tag: string;
  readonly targetOid: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
}

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() === value && value.length > 0;
}

function hasStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonEmptyString);
}

function validApprovals(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

type RepositoryIdentity = Pick<
  RepositoryMetadata,
  "id" | "owner" | "name" | "visibility" | "objectFormat" | "defaultBranch"
>;

function repositoryIdentity(data: Record<string, unknown>): RepositoryIdentity | null {
  const { id, owner, name, visibility, objectFormat, defaultBranch } = data;
  if (
    !nonEmptyString(id) ||
    !nonEmptyString(owner) ||
    !nonEmptyString(name) ||
    !nonEmptyString(visibility) ||
    !nonEmptyString(objectFormat) ||
    !nonEmptyString(defaultBranch)
  )
    return null;
  return { id, owner, name, visibility, objectFormat, defaultBranch };
}

type RepositoryState = Pick<RepositoryMetadata, "archived" | "viewerCanAdminister" | "branches">;

function repositoryState(data: Record<string, unknown>): RepositoryState | null {
  const { archived, viewerCanAdminister } = data;
  const branches = data.branches;
  if (
    typeof archived !== "boolean" ||
    typeof viewerCanAdminister !== "boolean" ||
    !hasStringArray(branches)
  )
    return null;
  return { archived, viewerCanAdminister, branches };
}

export function decodeRepositoryMetadata(raw: unknown): RepositoryMetadata | null {
  const data = record(raw);
  if (!data) return null;
  const identity = repositoryIdentity(data);
  const state = repositoryState(data);
  if (!identity || !state) return null;
  return { ...identity, ...state };
}

export function metadataReport(metadata: RepositoryMetadata): ProviderMetadataReport {
  const {
    id,
    owner,
    name,
    visibility,
    objectFormat,
    defaultBranch,
    archived,
    viewerCanAdminister,
  } = metadata;
  return {
    id,
    owner,
    name,
    visibility,
    objectFormat,
    defaultBranch,
    archived,
    viewerCanAdminister,
  };
}

function decodeBranchRule(raw: unknown): BranchRuleReport | null {
  const rule = record(raw);
  if (!rule) return null;
  const {
    pattern,
    requirePull,
    requiredChecks,
    requireUpToDate,
    requireLinearHistory,
    requiredApprovals,
    dismissStaleApprovals,
  } = rule;
  if (
    !nonEmptyString(pattern) ||
    typeof requirePull !== "boolean" ||
    !hasStringArray(requiredChecks)
  )
    return null;
  if (typeof requireUpToDate !== "boolean" || typeof requireLinearHistory !== "boolean")
    return null;
  if (!validApprovals(requiredApprovals)) return null;
  if (typeof dismissStaleApprovals !== "boolean") return null;
  return {
    pattern,
    requirePull,
    requiredChecks,
    requireUpToDate,
    requireLinearHistory,
    requiredApprovals,
    dismissStaleApprovals,
  };
}

export function decodeBranchRules(raw: unknown): readonly BranchRuleReport[] | null {
  if (!Array.isArray(raw)) return null;
  const rules: BranchRuleReport[] = [];
  for (const item of raw) {
    const rule = decodeBranchRule(item);
    if (!rule) return null;
    rules.push(rule);
  }
  return rules;
}

export function decodeTagRules(raw: unknown): readonly TagRuleReport[] | null {
  if (!Array.isArray(raw)) return null;
  const rules: TagRuleReport[] = [];
  for (const item of raw) {
    const rule = record(item);
    if (!rule || !nonEmptyString(rule.pattern)) return null;
    rules.push({ pattern: rule.pattern });
  }
  return rules;
}

export function decodeReleases(raw: unknown): readonly ReleaseSummary[] | null {
  if (!Array.isArray(raw)) return null;
  const releases: ReleaseSummary[] = [];
  for (const item of raw) {
    const release = record(item);
    if (
      !release ||
      !nonEmptyString(release.tag) ||
      !isFullGitObjectId(release.targetOid) ||
      typeof release.draft !== "boolean" ||
      typeof release.prerelease !== "boolean"
    )
      return null;
    releases.push({
      tag: release.tag,
      targetOid: release.targetOid,
      draft: release.draft,
      prerelease: release.prerelease,
    });
  }
  return releases;
}
