import assert from "node:assert/strict";
import test from "node:test";

import {
  imageIdempotencyKey,
  matchesArchive,
  matchesManifest,
  matchesVerification,
  validateImagePublicationInput,
  type ImageArchiveRecord,
  type ImageManifestRecord,
  type ImageVerificationRecord,
} from "../src/domain/image/publication.ts";
import {
  imageBuild,
  imageDigest,
  imageInput,
  imageRelease,
  imageRepository,
  imageTarget,
} from "./helpers/image-publication-fixture.ts";

function withRelease(overrides: Record<string, unknown>): unknown {
  return { ...imageInput(), release: { ...imageRelease(), ...overrides } };
}

function withBuild(overrides: Record<string, unknown>): unknown {
  return { ...imageInput(), build: { ...imageBuild(), ...overrides } };
}

function archive(): ImageArchiveRecord {
  return { ...imageBuild(), state: "archive-built" };
}

function manifest(): ImageManifestRecord {
  return {
    repository: imageRepository,
    tag: "v1.3.0",
    digest: imageDigest,
    platform: "linux/amd64",
    revisionLabel: `release-1@${imageTarget}`,
    runtimeVersion: "1.3.0",
  };
}

function verification(): ImageVerificationRecord {
  return {
    manifest: manifest(),
    runtimeVersion: "1.3.0",
    revisionLabel: `release-1@${imageTarget}`,
    platform: "linux/amd64",
    cliSmoke: true,
  };
}

void test("M6 image parser accepts stable SHA-1/SHA-256 and multiline controls", () => {
  assert.notEqual(validateImagePublicationInput(imageInput()), null);
  assert.notEqual(
    validateImagePublicationInput(withRelease({ notes: "first line\nsecond line" })),
    null,
  );
  const sha256 = "e".repeat(64);
  assert.notEqual(
    validateImagePublicationInput({
      release: {
        ...imageRelease(),
        targetOid: sha256,
        landingSha: sha256,
        landingTree: sha256,
      },
      build: { ...imageBuild(), targetOid: sha256, sourceTree: sha256 },
    }),
    null,
  );
});

void test("M6 image parser rejects malformed release identities and scalar controls", () => {
  const cases: readonly unknown[] = [
    null,
    [],
    "input",
    {},
    withRelease({ schema: 2 }),
    withRelease({ id: "not-a-digest" }),
    withRelease({ id: 42 }),
    withRelease({ proposalId: "not-a-digest" }),
    withRelease({ repository: "not-a-repository" }),
    withRelease({ repository: "acme/widget\n" }),
    withRelease({ repository: "x".repeat(1_048_577) }),
    withRelease({ tag: "1.3.0" }),
    withRelease({ tag: "v01.3.0" }),
    withRelease({ releaseName: "v1.3.1" }),
    withRelease({ targetOid: "abbreviated" }),
    withRelease({ landingSha: "abbreviated" }),
    withRelease({ landingSha: "e".repeat(64) }),
    withRelease({ landingTree: "abbreviated" }),
    withRelease({ landingTree: "e".repeat(64) }),
    withRelease({ notes: "bad\u0000notes" }),
    withRelease({ notes: "x".repeat(1_048_577) }),
    withRelease({ notes: 42 }),
    withRelease({ mergeMethod: "rebase" }),
    withRelease({ expectedReleaseId: "" }),
    withRelease({ expectedReleaseId: " " }),
    withRelease({ expectedReleaseId: 42 }),
  ];
  for (const input of cases) assert.equal(validateImagePublicationInput(input), null);
});

void test("M6 image parser rejects malformed build identities and paths", () => {
  const cases: readonly unknown[] = [
    withBuild({ repository: "not-a-repository" }),
    withBuild({ releaseId: "" }),
    withBuild({ releaseId: " release-1" }),
    withBuild({ releaseId: "release-1\n" }),
    withBuild({ tag: "v1.3" }),
    withBuild({ targetOid: "abbreviated" }),
    withBuild({ sourceTree: "abbreviated" }),
    withBuild({ sourceTree: "e".repeat(64) }),
    withBuild({ dockerfile: "/Dockerfile" }),
    withBuild({ dockerfile: "Dockerfile/" }),
    withBuild({ dockerfile: "src\\cli.ts" }),
    withBuild({ dockerfile: "src//cli.ts" }),
    withBuild({ dockerfile: "./Dockerfile" }),
    withBuild({ dockerfile: "src/../cli.ts" }),
    withBuild({ dockerfile: ".git/config" }),
    withBuild({ platform: "linux/arm64" }),
    withBuild({ platform: 42 }),
    withBuild({ buildInputs: "Dockerfile" }),
    withBuild({ buildInputs: ["src//cli.ts"] }),
    withBuild({ buildInputs: ["../outside"] }),
    withBuild({ archiveSha256: `sha256:${"d".repeat(64)}` }),
    withBuild({ archiveSha256: "D".repeat(64) }),
    withBuild({ expectedDigest: "d".repeat(64) }),
    withBuild({ expectedDigest: `sha256:${"C".repeat(64)}` }),
    withBuild({ imageRepository: "not-a-url" }),
    withBuild({ imageRepository: "http://registry.example.test/team/widget" }),
    withBuild({ imageRepository: "https://user:secret@registry.example.test/team/widget" }),
    withBuild({ imageRepository: "https://registry.example.test/team/widget?query=1" }),
    withBuild({ imageRepository: "https://registry.example.test/team/widget#fragment" }),
    withBuild({ imageRepository: "https://registry.example.test/team/widget\n" }),
    withBuild({ runtimeVersion: "v1.3.0" }),
    withBuild({ runtimeVersion: "1.3" }),
    withBuild({ runtimeVersion: "01.3.0" }),
    withBuild({ runtimeVersion: 42 }),
  ];
  for (const input of cases) assert.equal(validateImagePublicationInput(input), null);
});

void test("M6 image parser rejects cross-field release/build contradictions", () => {
  const cases: readonly unknown[] = [
    { release: imageRelease(), build: { ...imageBuild(), repository: "other/widget" } },
    { release: imageRelease(), build: { ...imageBuild(), tag: "v1.3.1" } },
    { release: imageRelease(), build: { ...imageBuild(), targetOid: "e".repeat(40) } },
    { release: imageRelease(), build: { ...imageBuild(), sourceTree: "e".repeat(40) } },
    { release: imageRelease(), build: { ...imageBuild(), releaseId: "release-2" } },
  ];
  for (const input of cases) assert.equal(validateImagePublicationInput(input), null);
});

void test("M6 image matchers reject every contradictory artifact field", () => {
  const identity = imageBuild();
  assert.equal(matchesArchive(identity, { ...archive(), tag: "v1.3.1" }), false);
  assert.equal(matchesArchive(identity, { ...archive(), archiveSha256: "0".repeat(64) }), false);

  assert.equal(matchesManifest(identity, { ...manifest(), repository: "other" }), false);
  assert.equal(matchesManifest(identity, { ...manifest(), tag: "v1.3.1" }), false);
  assert.equal(
    matchesManifest(identity, { ...manifest(), digest: `sha256:${"e".repeat(64)}` }),
    false,
  );
  assert.equal(matchesManifest(identity, { ...manifest(), revisionLabel: "other" }), false);
  assert.equal(matchesManifest(identity, { ...manifest(), runtimeVersion: "1.3.1" }), false);

  assert.equal(
    matchesVerification(identity, { ...verification(), runtimeVersion: "1.3.1" }),
    false,
  );
  assert.equal(matchesVerification(identity, { ...verification(), revisionLabel: "other" }), false);
  assert.equal(matchesVerification(identity, { ...verification(), cliSmoke: false }), false);
  assert.equal(
    matchesVerification(identity, {
      ...verification(),
      manifest: { ...manifest(), digest: `sha256:${"e".repeat(64)}` },
    }),
    false,
  );
});

void test("M6 image idempotency binds the complete immutable build and stage", () => {
  const input = imageInput();
  assert.equal(imageIdempotencyKey(input, "archive"), imageIdempotencyKey(input, "archive"));
  assert.notEqual(imageIdempotencyKey(input, "archive"), imageIdempotencyKey(input, "manifest"));
  assert.notEqual(
    imageIdempotencyKey(input, "archive"),
    imageIdempotencyKey(
      { release: imageRelease(), build: { ...imageBuild(), runtimeVersion: "1.3.1" } },
      "archive",
    ),
  );
});
