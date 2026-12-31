import {
  imageIdempotencyKey,
  makeImagePublicationBlocker,
  matchesArchive,
  matchesManifest,
  matchesVerification,
  validateImagePublicationInput,
  type ImageArchiveRecord,
  type ImageBlocked,
  type ImageManifestRecord,
  type ImageObservation,
  type ImagePublicationBlocker,
  type ImagePublicationBlockerCode,
  type ImagePublicationResult,
  type ImagePublicationInput,
} from "../domain/image/publication.ts";
import type { ForgeCommit } from "../domain/forge/model.ts";
import {
  matchesRelease,
  releasePublicationId,
  matchesTag,
  type PublicationObservation,
  type ReleasePublicationRecord,
  type ReleaseTagRecord,
  type VendorReleaseRecord,
} from "../domain/release/publication.ts";
import type { ReleaseProposalResult } from "../domain/proposal/model.ts";
import type {
  ImagePublicationExecution,
  ImagePublicationPort,
  ImagePublicationUseCasePorts,
  ImageVerificationResult,
  ImageWriteResult,
  PreparedImagePublicationPorts,
} from "../ports/image.ts";
import {
  makeImmutableProposal,
  releaseConfigDigest,
  type ImmutableProposalRecord,
} from "../domain/proposal/lifecycle.ts";
import { generatePrepared, prepareProposal } from "./propose-release.ts";

type ImageStageResult<T> =
  | { readonly ok: true; readonly value: T; readonly action: "created" | "existing" }
  | { readonly ok: false; readonly blocker: ImagePublicationBlocker };

function blocked(code: ImagePublicationBlockerCode): ImageBlocked {
  return { status: "blocked", blockers: [makeImagePublicationBlocker(code)] };
}

function stageBlocked(code: ImagePublicationBlockerCode): ImageStageResult<never> {
  return { ok: false, blocker: makeImagePublicationBlocker(code) };
}

async function observeSafely<T>(
  observation: () => Promise<ImageObservation<T>>,
): Promise<ImageObservation<T>> {
  try {
    return await observation();
  } catch {
    return { state: "unknown" };
  }
}

async function observeReleaseSafely<T>(
  observation: () => Promise<PublicationObservation<T>>,
): Promise<PublicationObservation<T>> {
  try {
    return await observation();
  } catch {
    return { state: "unknown" };
  }
}

async function writeSafely<T>(
  write: () => Promise<ImageWriteResult<T>>,
): Promise<ImageWriteResult<T>> {
  try {
    return await write();
  } catch {
    return { status: "lost" };
  }
}

async function verifySafely(
  port: ImagePublicationPort,
  request: Parameters<ImagePublicationPort["verify"]>[0],
): Promise<ImageVerificationResult> {
  try {
    return await port.verify(request);
  } catch {
    return { ok: false };
  }
}

function contradictsReceipt<T>(result: ImageWriteResult<T>, matches: (actual: T) => boolean) {
  return "value" in result && result.value !== undefined && !matches(result.value);
}

async function confirmImageStage<T>(
  observe: () => Promise<ImageObservation<T>>,
  matches: (actual: T) => boolean,
  result: ImageWriteResult<T>,
): Promise<ImageStageResult<T>> {
  const after = await observeSafely(observe);
  if (after.state === "unknown") return stageBlocked("IMAGE_UNKNOWN");
  if (after.state === "present") {
    if (!matches(after.value) || contradictsReceipt(result, matches))
      return stageBlocked("IMAGE_CONFLICT");
    return {
      ok: true,
      value: after.value,
      action: result.status === "created" ? "created" : "existing",
    };
  }
  if (result.status === "denied") return stageBlocked("IMAGE_WRITE_DENIED");
  if (result.status === "conflict") return stageBlocked("IMAGE_CONFLICT");
  if (result.status === "lost") return stageBlocked("IMAGE_WRITE_UNVERIFIED");
  return stageBlocked("IMAGE_WRITE_FAILED");
}

async function reconcileImageStage<T>(
  observe: () => Promise<ImageObservation<T>>,
  write: () => Promise<ImageWriteResult<T>>,
  matches: (actual: T) => boolean,
  capabilities: { readonly write: boolean },
  preflight: () => Promise<ImageBlocked | null>,
): Promise<ImageStageResult<T>> {
  const initial = await observeSafely(observe);
  if (initial.state === "unknown") return stageBlocked("IMAGE_UNKNOWN");
  if (initial.state === "present") {
    if (!matches(initial.value)) return stageBlocked("IMAGE_CONFLICT");
    return { ok: true, value: initial.value, action: "existing" };
  }
  if (!capabilities.write) return stageBlocked("IMAGE_UNSUPPORTED");

  const failure = await preflight();
  if (failure !== null) return stageBlocked(failure.blockers[0]?.code ?? "IMAGE_RELEASE_UNKNOWN");
  const result = await writeSafely(write);
  return confirmImageStage(observe, matches, result);
}

function verifyProposalParents(
  commit: ForgeCommit,
  input: Parameters<typeof verifySource>[0],
  expected?: ImmutableProposalRecord,
): ImageBlocked | null {
  if (expected !== undefined) {
    const merge = input.release.mergeMethod === "merge";
    if (
      commit.subject !== expected.title ||
      commit.parents[0] !== expected.source ||
      commit.parents.length !== (merge ? 2 : 1) ||
      (merge && commit.parents[1] !== expected.head)
    )
      return blocked("IMAGE_RELEASE_CONFLICT");
  }

  return null;
}

async function verifySource(
  input: {
    readonly release: ReleasePublicationRecord;
    readonly build: { readonly targetOid: string; readonly sourceTree: string };
  },
  ports: ImagePublicationUseCasePorts,
  expected?: ImmutableProposalRecord,
): Promise<ImageBlocked | null> {
  let commit: ForgeCommit | null;
  try {
    commit = await ports.sourceGit.readCommit(input.release.targetOid);
  } catch {
    return blocked("IMAGE_RELEASE_UNKNOWN");
  }
  if (commit === null) return blocked("IMAGE_RELEASE_INVALID");
  const conflict = verifyProposalParents(commit, input, expected);
  if (conflict) return conflict;
  if (
    commit.repository !== input.release.repository ||
    commit.sha !== input.release.landingSha ||
    commit.tree !== input.release.landingTree ||
    commit.sha !== input.build.targetOid ||
    commit.tree !== input.build.sourceTree
  )
    return blocked("IMAGE_RELEASE_CONFLICT");
  return null;
}

async function verifyReleaseContext(
  release: ReleasePublicationRecord,
  ports: ImagePublicationUseCasePorts,
): Promise<ImageBlocked | null> {
  if (!ports.release.capabilities.consistentReads || !ports.release.capabilities.immutableTags)
    return blocked("IMAGE_RELEASE_UNKNOWN");
  const tag = await observeReleaseSafely<ReleaseTagRecord>(() =>
    ports.release.observeTag({ repository: release.repository, tag: release.tag }),
  );
  if (tag.state === "unknown") return blocked("IMAGE_RELEASE_UNKNOWN");
  if (tag.state === "absent") return blocked("IMAGE_RELEASE_INVALID");
  if (
    !matchesTag(
      { repository: release.repository, tag: release.tag, targetOid: release.targetOid },
      tag.value,
    )
  )
    return blocked("IMAGE_RELEASE_CONFLICT");

  const vendor = await observeReleaseSafely<VendorReleaseRecord>(() =>
    ports.release.observeRelease({ repository: release.repository, tag: release.tag }),
  );
  if (vendor.state === "unknown") return blocked("IMAGE_RELEASE_UNKNOWN");
  if (vendor.state === "absent") return blocked("IMAGE_RELEASE_INVALID");
  if (
    !matchesRelease(
      {
        repository: release.repository,
        tag: release.tag,
        targetOid: release.targetOid,
        notes: release.notes,
        releaseName: release.releaseName,
        expectedReleaseId: release.expectedReleaseId,
      },
      vendor.value,
    )
  )
    return blocked("IMAGE_RELEASE_CONFLICT");
  return null;
}

function archiveBuilt(
  archive: ImageStageResult<ImageArchiveRecord> & { readonly ok: true },
  blocker: ImagePublicationBlocker,
): ImagePublicationResult {
  return {
    status: "archive-built",
    action: archive.action,
    archive: archive.value,
    blockers: [blocker],
  };
}

function uploaded(
  archive: ImageStageResult<ImageArchiveRecord> & { readonly ok: true },
  manifest: ImageStageResult<ImageManifestRecord> & { readonly ok: true },
  blocker: ImagePublicationBlocker,
): ImagePublicationResult {
  return {
    status: "image-uploaded",
    action: manifest.action,
    archive: archive.value,
    manifest: manifest.value,
    blockers: [blocker],
  };
}

async function publishManifest(
  ports: ImagePublicationUseCasePorts,
  input: ImagePublicationInput,
  archive: ImageStageResult<ImageArchiveRecord> & { readonly ok: true },
): Promise<ImagePublicationResult> {
  const manifest = await reconcileImageStage<ImageManifestRecord>(
    () =>
      ports.image.observeManifest({
        repository: input.build.imageRepository,
        tag: input.build.tag,
      }),
    () =>
      ports.image.uploadManifest({
        repository: input.build.imageRepository,
        tag: input.build.tag,
        expectedDigest: input.build.expectedDigest,
        idempotencyKey: imageIdempotencyKey(input, "manifest"),
      }),
    (actual) => matchesManifest(input.build, actual),
    {
      write: ports.image.capabilities.upload && ports.image.capabilities.immutableTags,
    },
    () => verifyReleaseContext(input.release, ports),
  );
  if (!manifest.ok) return archiveBuilt(archive, manifest.blocker);

  if (!ports.image.capabilities.verify)
    return uploaded(archive, manifest, makeImagePublicationBlocker("IMAGE_UNSUPPORTED"));

  const verification = await verifySafely(ports.image, {
    repository: input.build.imageRepository,
    tag: input.build.tag,
    digest: input.build.expectedDigest,
    expectedRevisionLabel: `${input.build.releaseId}@${input.build.targetOid}`,
    expectedRuntimeVersion: input.build.runtimeVersion,
    expectedPlatform: input.build.platform,
  });
  if (!verification.ok || !matchesVerification(input.build, verification.value))
    return uploaded(archive, manifest, makeImagePublicationBlocker("IMAGE_VERIFICATION_FAILED"));

  return {
    status: "image-verified",
    action: archive.action === "created" || manifest.action === "created" ? "created" : "existing",
    archive: archive.value,
    manifest: manifest.value,
    verification: verification.value,
  };
}

function supportsImage(image: ImagePublicationPort) {
  const { build, upload, verify } = image.capabilities;
  return build || upload || verify;
}

/** Build an archive, reconcile its manifest independently, and verify the pulled runtime. */
export async function publishImage(
  value: unknown,
  ports: ImagePublicationUseCasePorts,
  execution: ImagePublicationExecution,
  expected?: ImmutableProposalRecord,
): Promise<ImagePublicationResult> {
  if (!execution.enabled) return blocked("IMAGE_DISABLED");
  if (!execution.enableWrites) return blocked("IMAGE_WRITES_DISABLED");

  const input = validateImagePublicationInput(value);
  if (input === null) return blocked("IMAGE_INPUT_INVALID");
  if (!supportsImage(ports.image)) return blocked("IMAGE_UNSUPPORTED");
  if (!ports.image.capabilities.consistentReads) return blocked("IMAGE_UNKNOWN");

  const source = await verifySource(input, ports, expected);
  if (source !== null) return source;

  const archive = await reconcileImageStage<ImageArchiveRecord>(
    () =>
      ports.image.observeArchive({
        repository: input.build.repository,
        tag: input.build.tag,
      }),
    () =>
      ports.image.build({
        input: input.build,
        idempotencyKey: imageIdempotencyKey(input, "archive"),
      }),
    (actual) => matchesArchive(input.build, actual),
    { write: ports.image.capabilities.build },
    () => verifyReleaseContext(input.release, ports),
  );
  if (!archive.ok) return blocked(archive.blocker.code);

  const context = await verifyReleaseContext(input.release, ports);
  if (context !== null)
    return archiveBuilt(
      archive,
      context.blockers[0] ?? makeImagePublicationBlocker("IMAGE_RELEASE_UNKNOWN"),
    );

  return publishManifest(ports, input, archive);
}

function imageReleaseFailure(
  release: ReleasePublicationRecord,
  expected: ImmutableProposalRecord,
): ImageBlocked | null {
  if (
    release.id !== releasePublicationId(release) ||
    release.repository !== expected.repository ||
    release.proposalId !== expected.id ||
    release.tag !== `v${expected.version}` ||
    release.notes !== expected.body ||
    release.landingTree !== expected.tree ||
    release.landingSha === expected.source
  )
    return blocked("IMAGE_RELEASE_CONFLICT");

  return null;
}

/** Use the reviewed plan configuration; no registry operation occurs when images are disabled. */
export async function publishPreparedImage(
  ports: PreparedImagePublicationPorts,
  input: unknown,
  enableWrites: boolean,
): Promise<ReleaseProposalResult | ImagePublicationResult> {
  if (!enableWrites) return blocked("IMAGE_WRITES_DISABLED");

  const prepared = await prepareProposal({ ...ports, providerSelected: true });
  if (!prepared.ok) return prepared.result;
  if (prepared.config.publishImage !== true) return blocked("IMAGE_DISABLED");
  const parsed = validateImagePublicationInput(input);
  if (parsed === null) return blocked("IMAGE_INPUT_INVALID");
  if (!supportsImage(ports.image)) return blocked("IMAGE_UNSUPPORTED");
  const generated = await generatePrepared(ports, prepared, null);
  if (generated.status === "blocked") return generated;
  let expected: ImmutableProposalRecord;
  try {
    expected = makeImmutableProposal(
      generated.manifest,
      prepared.plan,
      releaseConfigDigest(prepared.config),
    );
  } catch {
    return blocked("IMAGE_RELEASE_INVALID");
  }
  const { release } = parsed;
  const failure = imageReleaseFailure(release, expected);
  if (failure) return failure;
  return publishImage(parsed, ports, { enabled: true, enableWrites }, expected);
}
