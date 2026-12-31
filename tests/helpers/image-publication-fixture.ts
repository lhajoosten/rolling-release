import type { ImageBuildInput, ImagePublicationInput } from "../../src/domain/image/publication.ts";
import type { ReleasePublicationRecord } from "../../src/domain/release/publication.ts";

export const imageRepository = "https://registry.example.test/team/widget";
export const imageTarget = "a".repeat(40);
export const imageSourceTree = "b".repeat(40);
export const imageDigest = `sha256:${"c".repeat(64)}`;

export function imageRelease(): ReleasePublicationRecord {
  return {
    schema: 1,
    id: `sha256:${"1".repeat(64)}`,
    repository: "acme/widget",
    proposalId: `sha256:${"2".repeat(64)}`,
    tag: "v1.3.0",
    targetOid: imageTarget,
    notes: "notes",
    releaseName: "v1.3.0",
    expectedReleaseId: "release-1",
    landingSha: imageTarget,
    landingTree: imageSourceTree,
    mergeMethod: "merge",
  };
}

export function imageBuild(): ImageBuildInput {
  return {
    repository: "acme/widget",
    releaseId: "release-1",
    tag: "v1.3.0",
    targetOid: imageTarget,
    sourceTree: imageSourceTree,
    dockerfile: "Dockerfile",
    platform: "linux/amd64",
    buildInputs: ["Dockerfile", "src/cli.ts"],
    archiveSha256: "d".repeat(64),
    expectedDigest: imageDigest,
    imageRepository,
    runtimeVersion: "1.3.0",
  };
}

export function imageInput(): ImagePublicationInput {
  return { release: imageRelease(), build: imageBuild() };
}
