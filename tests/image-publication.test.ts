import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  buildDeterministicArchive,
  createUnsupportedImagePublicationPort,
} from "../src/adapters/image.ts";
import { publishImage } from "../src/application/publish-image.ts";
import {
  imageIdempotencyKey,
  matchesArchive,
  matchesManifest,
  matchesVerification,
  validateImagePublicationInput,
  type ImageArchiveRecord,
  type ImageBuildInput,
  type ImageManifestRecord,
  type ImageObservation,
  type ImagePublicationCapabilities,
  type ImagePublicationInput,
  type ImageVerificationRecord,
} from "../src/domain/image/publication.ts";
import type { ForgeCommit } from "../src/domain/forge/model.ts";
import type {
  ReleasePublicationRecord,
  ReleaseTagRecord,
  VendorReleaseRecord,
} from "../src/domain/release/publication.ts";
import type {
  ImagePublicationPort,
  ImagePublicationUseCasePorts,
  ImageVerificationResult,
  ImageWriteResult,
} from "../src/ports/image.ts";
import type {
  ReleasePublicationGitPort,
  ReleasePublicationPort,
} from "../src/ports/publication.ts";

const repository = "acme/widget";
const releaseId = "release-1";
const tag = "v1.3.0";
const target = "a".repeat(40);
const sourceTree = "b".repeat(40);
const digest = `sha256:${"c".repeat(64)}`;
const archiveHash = "d".repeat(64);
const imageRepository = "https://registry.example.test/team/widget";

function buildInput(): ImageBuildInput {
  return {
    repository,
    releaseId,
    tag,
    targetOid: target,
    sourceTree,
    dockerfile: "Dockerfile",
    platform: "linux/amd64",
    buildInputs: ["Dockerfile", "src/cli.ts"],
    archiveSha256: archiveHash,
    expectedDigest: digest,
    imageRepository,
    runtimeVersion: "1.3.0",
  };
}

function releaseRecord(): ReleasePublicationRecord {
  return {
    schema: 1,
    id: `sha256:${"1".repeat(64)}`,
    repository,
    proposalId: `sha256:${"2".repeat(64)}`,
    tag,
    targetOid: target,
    notes: "notes",
    releaseName: tag,
    expectedReleaseId: releaseId,
    landingSha: target,
    landingTree: sourceTree,
    mergeMethod: "merge",
  };
}

function input(): ImagePublicationInput {
  return { release: releaseRecord(), build: buildInput() };
}

function archive(): ImageArchiveRecord {
  return { ...buildInput(), state: "archive-built" };
}

function manifest(): ImageManifestRecord {
  return {
    repository: imageRepository,
    tag,
    digest,
    platform: "linux/amd64",
    revisionLabel: `${releaseId}@${target}`,
    runtimeVersion: "1.3.0",
  };
}

function verification(): ImageVerificationRecord {
  return {
    manifest: manifest(),
    runtimeVersion: "1.3.0",
    revisionLabel: `${releaseId}@${target}`,
    platform: "linux/amd64",
    cliSmoke: true,
  };
}

function commit(): ForgeCommit {
  return {
    repository,
    sha: target,
    tree: sourceTree,
    parents: ["f".repeat(40)],
    subject: "chore(release): v1.3.0",
    authorName: "Fixture",
    authorEmail: "fixture@example.invalid",
  };
}

function tagRecord(): ReleaseTagRecord {
  return { repository, tag, objectSha: target, commitSha: target, peeled: true };
}

function vendorRelease(): VendorReleaseRecord {
  return {
    id: releaseId,
    repository,
    tag,
    name: tag,
    body: "notes",
    targetOid: target,
    draft: false,
    prerelease: false,
    latest: false,
  };
}

const qualified: ImagePublicationCapabilities = {
  build: true,
  upload: true,
  immutableTags: true,
  consistentReads: true,
  verify: true,
};

interface PortFixture {
  readonly archive?: readonly ImageObservation<ImageArchiveRecord>[];
  readonly manifest?: readonly ImageObservation<ImageManifestRecord>[];
  readonly build?: (request: unknown) => ImageWriteResult<ImageArchiveRecord>;
  readonly upload?: (request: unknown) => ImageWriteResult<ImageManifestRecord>;
  readonly verify?: () => ImageVerificationResult;
  readonly capabilities?: ImagePublicationCapabilities;
  readonly releaseTag?: ImageObservation<ReleaseTagRecord>;
  readonly release?: ImageObservation<VendorReleaseRecord>;
  readonly commit?: ForgeCommit | null;
}

function makePorts(fixture: PortFixture = {}): {
  readonly ports: ImagePublicationUseCasePorts;
  readonly builds: unknown[];
  readonly uploads: unknown[];
  readonly releaseWrites: unknown[];
} {
  const builds: unknown[] = [];
  const uploads: unknown[] = [];
  const releaseWrites: unknown[] = [];
  const archiveObservations = fixture.archive ?? [
    { state: "absent" },
    { state: "present", value: archive() },
  ];
  const manifestObservations = fixture.manifest ?? [
    { state: "absent" },
    { state: "present", value: manifest() },
  ];
  const build = fixture.build ?? (() => ({ status: "created", value: archive() }));
  const upload = fixture.upload ?? (() => ({ status: "created", value: manifest() }));
  const verify = fixture.verify ?? (() => ({ ok: true, value: verification() }));
  let archiveIndex = 0;
  let manifestIndex = 0;
  const image: ImagePublicationPort = {
    capabilities: fixture.capabilities ?? qualified,
    observeArchive: async () => archiveObservations[archiveIndex++] ?? { state: "unknown" },
    build: async (request) => {
      builds.push(request);
      return build(request);
    },
    observeManifest: async () => manifestObservations[manifestIndex++] ?? { state: "unknown" },
    uploadManifest: async (request) => {
      uploads.push(request);
      return upload(request);
    },
    verify: async () => verify(),
  };
  const release: ReleasePublicationPort = {
    capabilities: {
      createTag: true,
      publishRelease: true,
      immutableTags: true,
      consistentReads: true,
      humanMerge: true,
    },
    observeTag: async () => fixture.releaseTag ?? { state: "present", value: tagRecord() },
    observeRelease: async () => fixture.release ?? { state: "present", value: vendorRelease() },
    createTag: async (request) => {
      releaseWrites.push(request);
      return { status: "denied" };
    },
    publishRelease: async (request) => {
      releaseWrites.push(request);
      return { status: "denied" };
    },
  };
  const sourceGit: ReleasePublicationGitPort = {
    readCommit: async () => (fixture.commit === undefined ? commit() : fixture.commit),
    isAncestor: async () => true,
  };
  return {
    ports: { image, release, sourceGit },
    builds,
    uploads,
    releaseWrites,
  };
}

void test("M6 valid image input binds release, tag, tree, platform and digest identities", () => {
  const valid = validateImagePublicationInput(input());
  assert.notEqual(valid, null);
  assert.equal(matchesArchive(buildInput(), archive()), true);
  assert.equal(matchesManifest(buildInput(), manifest()), true);
  assert.equal(matchesVerification(buildInput(), verification()), true);
  assert.notEqual(
    imageIdempotencyKey(input(), "archive"),
    imageIdempotencyKey(
      { release: releaseRecord(), build: { ...buildInput(), dockerfile: "Containerfile" } },
      "archive",
    ),
  );
});

void test("M6 disabled configuration and disabled writes make zero external calls", async () => {
  const candidate = makePorts();

  const disabled = await publishImage(input(), candidate.ports, {
    enabled: false,
    enableWrites: true,
  });
  const noWrites = await publishImage(input(), candidate.ports, {
    enabled: true,
    enableWrites: false,
  });

  assert.equal(disabled.status, "blocked");
  assert.equal(disabled.blockers[0]?.code, "IMAGE_DISABLED");
  assert.equal(noWrites.status, "blocked");
  assert.equal(noWrites.blockers[0]?.code, "IMAGE_WRITES_DISABLED");
  assert.equal(candidate.builds.length, 0);
  assert.equal(candidate.uploads.length, 0);
  assert.equal(candidate.releaseWrites.length, 0);
});

void test("M6 unproven read or build capabilities fail closed without a mutation", async () => {
  const unreadable = makePorts({ capabilities: { ...qualified, consistentReads: false } });
  const unreadableResult = await publishImage(input(), unreadable.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(unreadableResult.status, "blocked");
  assert.equal(unreadableResult.blockers[0]?.code, "IMAGE_UNKNOWN");
  assert.equal(unreadable.builds.length, 0);
  assert.equal(unreadable.uploads.length, 0);

  const noBuild = makePorts({
    archive: [{ state: "absent" }],
    capabilities: { ...qualified, build: false },
  });
  const noBuildResult = await publishImage(input(), noBuild.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(noBuildResult.status, "blocked");
  assert.equal(noBuildResult.blockers[0]?.code, "IMAGE_UNSUPPORTED");
  assert.equal(noBuild.builds.length, 0);
  assert.equal(noBuild.uploads.length, 0);
});

void test("M6 build, upload and verified manifest produce image-verified exactly once", async () => {
  const candidate = makePorts();

  const result = await publishImage(input(), candidate.ports, {
    enabled: true,
    enableWrites: true,
  });

  assert.equal(result.status, "image-verified");
  assert.equal(result.action, "created");
  assert.equal(candidate.builds.length, 1);
  assert.equal(candidate.uploads.length, 1);
  assert.equal(candidate.releaseWrites.length, 0);
});

void test("M6 existing exact archive and manifest are reused without duplicate writes", async () => {
  const candidate = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [{ state: "present", value: manifest() }],
  });

  const result = await publishImage(input(), candidate.ports, {
    enabled: true,
    enableWrites: true,
  });

  assert.equal(result.status, "image-verified");
  assert.equal(result.action, "existing");
  assert.equal(candidate.builds.length, 0);
  assert.equal(candidate.uploads.length, 0);
});

void test("M6 offline archive withholds image-uploaded and image-verified", async () => {
  const candidate = makePorts({
    archive: [{ state: "absent" }, { state: "present", value: archive() }],
    manifest: [{ state: "absent" }],
    capabilities: { ...qualified, upload: false },
  });

  const result = await publishImage(input(), candidate.ports, {
    enabled: true,
    enableWrites: true,
  });

  assert.equal(result.status, "archive-built");
  assert.equal(result.blockers[0]?.code, "IMAGE_UNSUPPORTED");
  assert.equal(candidate.uploads.length, 0);
});

void test("M6 conflicting remote digest and lost responses reconcile without replacement", async () => {
  const conflict = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [
      {
        state: "present",
        value: { ...manifest(), digest: `sha256:${"e".repeat(64)}` },
      },
    ],
  });
  const conflictResult = await publishImage(input(), conflict.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(conflictResult.status, "archive-built");
  assert.equal(conflictResult.blockers[0]?.code, "IMAGE_CONFLICT");
  assert.equal(conflict.uploads.length, 0);

  const lost = makePorts({
    build: () => ({ status: "lost" }),
    upload: () => ({ status: "lost" }),
  });
  const lostResult = await publishImage(input(), lost.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(lostResult.status, "image-verified");
  assert.equal(lost.builds.length, 1);
  assert.equal(lost.uploads.length, 1);
});

void test("M6 unresolved writes and failed runtime verification are explicit", async () => {
  const unresolved = makePorts({
    archive: [{ state: "absent" }, { state: "absent" }],
    build: () => ({ status: "lost" }),
  });
  const unresolvedResult = await publishImage(input(), unresolved.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(unresolvedResult.status, "blocked");
  assert.equal(unresolvedResult.blockers[0]?.code, "IMAGE_WRITE_UNVERIFIED");
  assert.equal(unresolved.uploads.length, 0);

  const failed = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [{ state: "present", value: manifest() }],
    verify: () => ({ ok: false }),
  });
  const failedResult = await publishImage(input(), failed.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(failedResult.status, "image-uploaded");
  assert.equal(failedResult.blockers[0]?.code, "IMAGE_VERIFICATION_FAILED");
});

void test("M6 verification capability is required before claiming image-verified", async () => {
  const candidate = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [{ state: "present", value: manifest() }],
    capabilities: { ...qualified, verify: false },
  });

  const result = await publishImage(input(), candidate.ports, {
    enabled: true,
    enableWrites: true,
  });

  assert.equal(result.status, "image-uploaded");
  assert.equal(result.blockers[0]?.code, "IMAGE_UNSUPPORTED");
});

void test("M6 release context and source identity contradictions block image writes", async () => {
  const wrongTag = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [{ state: "present", value: manifest() }],
    releaseTag: { state: "present", value: { ...tagRecord(), commitSha: "e".repeat(40) } },
  });
  const wrongTagResult = await publishImage(input(), wrongTag.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(wrongTagResult.status, "archive-built");
  assert.equal(wrongTagResult.blockers[0]?.code, "IMAGE_RELEASE_CONFLICT");
  assert.equal(wrongTag.uploads.length, 0);

  const wrongCommit = makePorts({ commit: { ...commit(), tree: "e".repeat(40) } });
  const wrongCommitResult = await publishImage(input(), wrongCommit.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(wrongCommitResult.status, "blocked");
  assert.equal(wrongCommitResult.blockers[0]?.code, "IMAGE_RELEASE_CONFLICT");
  assert.equal(wrongCommit.builds.length, 0);
  assert.equal(wrongCommit.uploads.length, 0);
});

void test("M6 invalid release/build identities are rejected before any operation", async () => {
  assert.equal(
    validateImagePublicationInput({
      release: releaseRecord(),
      build: { ...buildInput(), platform: "linux/arm64" },
    }),
    null,
  );
  assert.equal(
    validateImagePublicationInput({
      release: releaseRecord(),
      build: { ...buildInput(), targetOid: "bad" },
    }),
    null,
  );

  const candidate = makePorts();
  const result = await publishImage(
    { release: releaseRecord(), build: { ...buildInput(), targetOid: "bad" } },
    candidate.ports,
    { enabled: true, enableWrites: true },
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "IMAGE_INPUT_INVALID");
  assert.equal(candidate.builds.length, 0);
  assert.equal(candidate.uploads.length, 0);
});

void test("M6 denied, conflicting and thrown writes use authoritative read-back", async () => {
  const denied = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [{ state: "absent" }, { state: "present", value: manifest() }],
    upload: () => ({ status: "denied" }),
  });
  const deniedResult = await publishImage(input(), denied.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(deniedResult.status, "image-verified");
  assert.equal(denied.uploads.length, 1);

  const unresolvedDenial = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [{ state: "absent" }, { state: "absent" }],
    upload: () => ({ status: "denied" }),
  });
  const unresolvedDenialResult = await publishImage(input(), unresolvedDenial.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(unresolvedDenialResult.status, "archive-built");
  assert.equal(unresolvedDenialResult.blockers[0]?.code, "IMAGE_WRITE_DENIED");

  const conflict = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [
      { state: "absent" },
      {
        state: "present",
        value: { ...manifest(), digest: `sha256:${"e".repeat(64)}` },
      },
    ],
    upload: () => ({ status: "conflict" }),
  });
  const conflictResult = await publishImage(input(), conflict.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(conflictResult.status, "archive-built");
  assert.equal(conflictResult.blockers[0]?.code, "IMAGE_CONFLICT");

  const thrown = makePorts({
    build: () => {
      throw new Error("injected transport failure");
    },
  });
  const thrownResult = await publishImage(input(), thrown.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(thrownResult.status, "image-verified");
});

void test("M6 unknown observations and unproven immutability prevent writes", async () => {
  const unknown = makePorts({ archive: [{ state: "unknown" }] });
  const unknownResult = await publishImage(input(), unknown.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(unknownResult.status, "blocked");
  assert.equal(unknownResult.blockers[0]?.code, "IMAGE_UNKNOWN");
  assert.equal(unknown.builds.length, 0);
  assert.equal(unknown.uploads.length, 0);

  const immutable = makePorts({
    archive: [{ state: "present", value: archive() }],
    manifest: [{ state: "absent" }],
    capabilities: { ...qualified, immutableTags: false },
  });
  const immutableResult = await publishImage(input(), immutable.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(immutableResult.status, "archive-built");
  assert.equal(immutableResult.blockers[0]?.code, "IMAGE_UNSUPPORTED");
  assert.equal(immutable.uploads.length, 0);

  const missingRelease = makePorts({
    archive: [{ state: "present", value: archive() }],
    release: { state: "absent" },
  });
  const missingReleaseResult = await publishImage(input(), missingRelease.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(missingReleaseResult.status, "archive-built");
  assert.equal(missingReleaseResult.blockers[0]?.code, "IMAGE_RELEASE_INVALID");
  assert.equal(missingRelease.uploads.length, 0);
});

void test("M6 unsupported hosted adapter never claims a registry transition", async () => {
  const port = createUnsupportedImagePublicationPort();

  const result = await port.build({ input: buildInput(), idempotencyKey: "fixture" });

  assert.equal(port.capabilities.build, false);
  assert.equal(result.status, "denied");
});

void test("M6 deterministic archive provenance hashes exact regular file bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-image-"));
  try {
    await writeFile(join(root, "Dockerfile"), "FROM scratch\n", "utf8");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src", "cli.ts"), "export {};\n", "utf8");
    const hash = createHash("sha256");
    for (const path of ["Dockerfile", "src/cli.ts"]) {
      hash.update(path);
      hash.update("\u0000");
      hash.update(await readFile(join(root, ...path.split("/"))));
      hash.update("\u0000");
    }
    const reviewed = { ...buildInput(), archiveSha256: hash.digest("hex") };

    const result = await buildDeterministicArchive(root, reviewed);

    assert.equal(result.status, "created");
    if (result.status === "created")
      assert.equal(result.value.archiveSha256, reviewed.archiveSha256);

    const mismatch = await buildDeterministicArchive(root, {
      ...reviewed,
      archiveSha256: "0".repeat(64),
    });
    assert.equal(mismatch.status, "conflict");

    await symlink(join(root, "Dockerfile"), join(root, "linked"));
    const linked = await buildDeterministicArchive(root, {
      ...reviewed,
      buildInputs: [...reviewed.buildInputs, "linked"],
    });
    assert.equal(linked.status, "denied");

    await symlink(join(root, "src"), join(root, "linked-src"));
    const linkedParent = await buildDeterministicArchive(root, {
      ...reviewed,
      buildInputs: [...reviewed.buildInputs, "linked-src/cli.ts"],
    });
    assert.equal(linkedParent.status, "denied");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test("M6 an absent release cannot start a new build", async () => {
  const candidate = makePorts({ archive: [{ state: "absent" }], release: { state: "absent" } });
  const result = await publishImage(input(), candidate.ports, {
    enabled: true,
    enableWrites: true,
  });
  assert.equal(candidate.builds.length, 0);
  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "IMAGE_RELEASE_INVALID");
});

void test("M6 runtime version must be the exact release version", () => {
  assert.equal(
    validateImagePublicationInput({
      ...input(),
      build: { ...buildInput(), runtimeVersion: "9.9.9" },
    }),
    null,
  );
});

void test("M6 a contradictory manifest receipt cannot be replaced by a different read-back", async () => {
  for (const status of ["created", "existing", "conflict"] as const) {
    const candidate = makePorts({
      upload: () => ({ status, value: { ...manifest(), digest: "sha256:" + "0".repeat(64) } }),
    });
    const result = await publishImage(input(), candidate.ports, {
      enabled: true,
      enableWrites: true,
    });
    assert.equal(result.status, "archive-built", status);
    assert.equal(result.blockers[0]?.code, "IMAGE_CONFLICT");
    assert.equal(candidate.uploads.length, 1);
  }
});
