import { createHash } from "node:crypto";

import { gitObjectFormat, isFullGitObjectId } from "../git/object-id.ts";
import type { ReleasePublicationRecord } from "../release/publication.ts";
import { canonicalJson, parseStableVersion } from "../release-plan/planner.ts";

export type ImagePlatform = "linux/amd64";

export interface ImageBuildInput {
  readonly repository: string;
  readonly releaseId: string;
  readonly tag: string;
  readonly targetOid: string;
  readonly sourceTree: string;
  readonly dockerfile: string;
  readonly platform: ImagePlatform;
  readonly buildInputs: readonly string[];
  readonly archiveSha256: string;
  readonly expectedDigest: string;
  readonly imageRepository: string;
  readonly runtimeVersion: string;
}

export interface ImageArchiveRecord extends ImageBuildInput {
  readonly state: "archive-built";
}

export interface ImageManifestRecord {
  readonly repository: string;
  readonly tag: string;
  readonly digest: string;
  readonly platform: ImagePlatform;
  readonly revisionLabel: string;
  readonly runtimeVersion: string;
}

export interface ImageVerificationRecord {
  readonly manifest: ImageManifestRecord;
  readonly runtimeVersion: string;
  readonly revisionLabel: string;
  readonly platform: ImagePlatform;
  readonly cliSmoke: boolean;
}

export interface ImagePublicationInput {
  readonly release: ReleasePublicationRecord;
  readonly build: ImageBuildInput;
}

export type ImageObservation<T> =
  | { readonly state: "absent" }
  | { readonly state: "present"; readonly value: T }
  | { readonly state: "unknown"; readonly detail?: string };

export interface ImagePublicationCapabilities {
  readonly build: boolean;
  readonly upload: boolean;
  readonly immutableTags: boolean;
  readonly consistentReads: boolean;
  readonly verify: boolean;
}

export const IMAGE_PUBLICATION_BLOCKER_DEFINITIONS = {
  IMAGE_DISABLED: {
    message: "Image publication is disabled by the reviewed release configuration.",
    retryable: false,
    safeAction: "Enable image publication explicitly or use the stable forge release alone.",
  },
  IMAGE_WRITES_DISABLED: {
    message: "Image publication requires explicit protected enablement.",
    retryable: false,
    safeAction: "Use the read-only plan or explicitly enable a qualified image publisher.",
  },
  IMAGE_UNSUPPORTED: {
    message: "The registry has not proven the required build, upload or verification guarantee.",
    retryable: false,
    safeAction:
      "Keep the archive unpublished and qualify the exact registry operation before retrying.",
  },
  IMAGE_INPUT_INVALID: {
    message: "The release or image build identity is malformed or contradictory.",
    retryable: false,
    safeAction: "Provide the verified release record and exact build inputs; do not publish.",
  },
  IMAGE_RELEASE_INVALID: {
    message: "The exact published release context or source commit is unavailable.",
    retryable: false,
    safeAction: "Complete the verified M5 tag and release before publishing an image.",
  },
  IMAGE_RELEASE_CONFLICT: {
    message: "The published release context contradicts the original image identity.",
    retryable: false,
    safeAction: "Stop without changing the tag, release or registry artifact.",
  },
  IMAGE_RELEASE_UNKNOWN: {
    message: "The published release context could not be observed completely.",
    retryable: true,
    safeAction: "Retry the identical read-only release observation.",
  },
  IMAGE_CONFLICT: {
    message: "An existing archive or manifest contradicts the original image identity.",
    retryable: false,
    safeAction: "Stop without replacing the remote tag or manifest.",
  },
  IMAGE_UNKNOWN: {
    message: "The registry state could not be observed completely.",
    retryable: true,
    safeAction: "Retry the identical read-only registry observation.",
  },
  IMAGE_WRITE_UNVERIFIED: {
    message: "An image write response was lost and remains unverified.",
    retryable: true,
    safeAction: "Read back the exact archive or manifest before repeating the original operation.",
  },
  IMAGE_WRITE_DENIED: {
    message: "The registry denied an image mutation.",
    retryable: false,
    safeAction: "Review scoped credentials without substitution or fallback.",
  },
  IMAGE_WRITE_FAILED: {
    message: "The registry did not verify the requested image transition.",
    retryable: true,
    safeAction: "Reobserve the exact artifact before any further action.",
  },
  IMAGE_VERIFICATION_FAILED: {
    message:
      "The pulled image did not match the reviewed runtime, revision, platform or CLI smoke contract.",
    retryable: false,
    safeAction: "Keep the forge release intact and require a new reviewed image build.",
  },
} as const;

export type ImagePublicationBlockerCode = keyof typeof IMAGE_PUBLICATION_BLOCKER_DEFINITIONS;

export interface ImagePublicationBlockerDetails {
  readonly detail?: string;
}

export interface ImagePublicationBlocker {
  readonly code: ImagePublicationBlockerCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly safeAction: string;
  readonly details?: ImagePublicationBlockerDetails;
}

export function makeImagePublicationBlocker(
  code: ImagePublicationBlockerCode,
  details?: ImagePublicationBlockerDetails,
): ImagePublicationBlocker {
  const definition = IMAGE_PUBLICATION_BLOCKER_DEFINITIONS[code];
  return {
    code,
    message: definition.message,
    retryable: definition.retryable,
    safeAction: definition.safeAction,
    ...(details === undefined ? {} : { details }),
  };
}

export interface ImageArchiveBuilt {
  readonly status: "archive-built";
  readonly action: "created" | "existing";
  readonly archive: ImageArchiveRecord;
  readonly blockers: readonly ImagePublicationBlocker[];
}

export interface ImageUploaded {
  readonly status: "image-uploaded";
  readonly action: "created" | "existing";
  readonly archive: ImageArchiveRecord;
  readonly manifest: ImageManifestRecord;
  readonly blockers: readonly ImagePublicationBlocker[];
}

export interface ImageVerified {
  readonly status: "image-verified";
  readonly action: "created" | "existing";
  readonly archive: ImageArchiveRecord;
  readonly manifest: ImageManifestRecord;
  readonly verification: ImageVerificationRecord;
}

export interface ImageBlocked {
  readonly status: "blocked";
  readonly blockers: readonly ImagePublicationBlocker[];
}

export type ImagePublicationResult =
  | ImageArchiveBuilt
  | ImageUploaded
  | ImageVerified
  | ImageBlocked;

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const tagPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" &&
    value.length <= 1_048_576 &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
    ? value
    : null;
}

function multilineText(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1_048_576) return null;
  const withoutLineBreaks = value.replace(/[\r\n\u2028\u2029]/gu, "");
  return /[\p{Cc}\p{Zl}\p{Zp}]/u.test(withoutLineBreaks) ? null : value;
}

function path(value: unknown): string | null {
  const parsed = text(value);
  if (parsed === null || parsed.startsWith("/") || parsed.endsWith("/") || parsed.includes("\\"))
    return null;
  return parsed
    .split("/")
    .some((part) => part === "" || part === "." || part === ".." || part === ".git")
    ? null
    : parsed;
}

function digest(value: unknown): string | null {
  return typeof value === "string" && digestPattern.test(value) ? value : null;
}

function sha256(value: unknown): string | null {
  return typeof value === "string" && sha256Pattern.test(value) ? value : null;
}

function validReleaseMetadata(value: Record<string, unknown>) {
  const repository = text(value.repository);
  const tag = text(value.tag);
  return (
    value.schema === 1 &&
    typeof value.id === "string" &&
    digestPattern.test(value.id) &&
    typeof value.proposalId === "string" &&
    digestPattern.test(value.proposalId) &&
    repository !== null &&
    repositoryPattern.test(repository) &&
    tag !== null &&
    tagPattern.test(tag) &&
    text(value.releaseName) === tag
  );
}

function sameSource(target: unknown, tree: unknown) {
  return (
    isFullGitObjectId(target) &&
    isFullGitObjectId(tree) &&
    gitObjectFormat(target) === gitObjectFormat(tree)
  );
}

function validVendorId(expectedReleaseId: unknown) {
  return (
    expectedReleaseId === null ||
    (typeof expectedReleaseId === "string" &&
      expectedReleaseId.length > 0 &&
      expectedReleaseId.trim() === expectedReleaseId)
  );
}
function validRelease(value: unknown): value is ReleasePublicationRecord {
  if (!isRecord(value) || !validReleaseMetadata(value)) return false;
  const { targetOid, landingSha, landingTree, mergeMethod, expectedReleaseId } = value;
  if (targetOid !== landingSha || !sameSource(targetOid, landingTree)) return false;
  if (multilineText(value.notes) === null || (mergeMethod !== "merge" && mergeMethod !== "squash"))
    return false;
  return validVendorId(expectedReleaseId);
}

function parseImageDestination(value: unknown) {
  const imageRepository = text(value);
  if (imageRepository === null) return null;
  let url: URL;
  try {
    url = new URL(imageRepository);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    return null;
  return imageRepository;
}

function parseBuildIdentity(value: Record<string, unknown>) {
  const repository = text(value.repository),
    releaseId = text(value.releaseId),
    tag = text(value.tag),
    runtimeVersion = text(value.runtimeVersion);
  if (
    !repository ||
    !repositoryPattern.test(repository) ||
    !releaseId ||
    releaseId.trim() !== releaseId ||
    !tag ||
    !tagPattern.test(tag) ||
    !runtimeVersion ||
    tag !== "v" + runtimeVersion ||
    parseStableVersion(runtimeVersion) === null
  )
    return null;
  return { repository, releaseId, tag, runtimeVersion };
}

function parseBuildFiles(value: Record<string, unknown>) {
  const dockerfile = path(value.dockerfile);
  const archiveSha256 = sha256(value.archiveSha256);
  const expectedDigest = digest(value.expectedDigest);
  if (
    dockerfile === null ||
    !Array.isArray(value.buildInputs) ||
    archiveSha256 === null ||
    expectedDigest === null
  )
    return null;
  const buildInputs: string[] = [];
  for (const item of value.buildInputs) {
    const parsed = path(item);
    if (parsed === null) return null;
    buildInputs.push(parsed);
  }
  return { dockerfile, buildInputs, archiveSha256, expectedDigest };
}

function parseBuild(value: unknown): ImageBuildInput | null {
  if (!isRecord(value) || value.platform !== "linux/amd64") return null;
  const { targetOid, sourceTree } = value;
  if (
    typeof targetOid !== "string" ||
    typeof sourceTree !== "string" ||
    !sameSource(targetOid, sourceTree)
  )
    return null;
  const identity = parseBuildIdentity(value);
  const files = parseBuildFiles(value);
  const imageRepository = parseImageDestination(value.imageRepository);
  if (!identity || !files || !imageRepository) return null;
  const { repository, releaseId, tag, runtimeVersion } = identity;
  const { dockerfile, buildInputs, archiveSha256, expectedDigest } = files;
  return {
    repository,
    releaseId,
    tag,
    targetOid,
    sourceTree,
    dockerfile,
    platform: "linux/amd64",
    buildInputs,
    archiveSha256,
    expectedDigest,
    imageRepository,
    runtimeVersion,
  };
}

export function validateImagePublicationInput(value: unknown): ImagePublicationInput | null {
  if (!isRecord(value) || !validRelease(value.release)) return null;
  const build = parseBuild(value.build);
  if (build === null) return null;
  const release = value.release;
  if (
    release.repository !== build.repository ||
    release.tag !== build.tag ||
    release.targetOid !== build.targetOid ||
    release.landingTree !== build.sourceTree ||
    release.expectedReleaseId !== build.releaseId
  )
    return null;
  return { release, build };
}

export function matchesArchive(identity: ImageBuildInput, actual: ImageArchiveRecord): boolean {
  return (
    actual.state === "archive-built" &&
    canonicalJson({ ...actual, state: undefined }) === canonicalJson(identity)
  );
}

export function matchesManifest(identity: ImageBuildInput, actual: ImageManifestRecord): boolean {
  return (
    actual.repository === identity.imageRepository &&
    actual.tag === identity.tag &&
    actual.digest === identity.expectedDigest &&
    actual.platform === identity.platform &&
    actual.revisionLabel === `${identity.releaseId}@${identity.targetOid}` &&
    actual.runtimeVersion === identity.runtimeVersion
  );
}

export function matchesVerification(
  identity: ImageBuildInput,
  actual: ImageVerificationRecord,
): boolean {
  return (
    matchesManifest(identity, actual.manifest) &&
    actual.runtimeVersion === identity.runtimeVersion &&
    actual.revisionLabel === `${identity.releaseId}@${identity.targetOid}` &&
    actual.platform === identity.platform &&
    actual.cliSmoke
  );
}

export function imageIdempotencyKey(
  input: ImagePublicationInput,
  stage: "archive" | "manifest" | "verify",
): string {
  return `sha256:${createHash("sha256")
    .update(
      canonicalJson({
        release: input.release,
        build: input.build,
        stage,
      }),
    )
    .digest("hex")}`;
}
