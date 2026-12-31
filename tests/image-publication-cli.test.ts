import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { releasePublicationId } from "../src/domain/release/publication.ts";
import { createProposalPorts } from "../src/cli/compose.ts";
import { prepareProposal } from "../src/application/propose-release.ts";
import { makeImmutableProposal, releaseConfigDigest } from "../src/domain/proposal/lifecycle.ts";
import { runCli } from "../src/cli/run.ts";
import { parseImageArguments } from "../src/cli/arguments.ts";
import type {
  ImageArchiveRecord,
  ImageBuildInput,
  ImageManifestRecord,
  ImagePublicationInput,
  ImageVerificationRecord,
} from "../src/domain/image/publication.ts";
import type { ForgeCommit } from "../src/domain/forge/model.ts";
import type {
  ReleasePublicationRecord,
  ReleaseTagRecord,
  VendorReleaseRecord,
} from "../src/domain/release/publication.ts";
import type { ImagePublicationPort } from "../src/ports/image.ts";
import type {
  ReleasePublicationGitPort,
  ReleasePublicationPort,
} from "../src/ports/publication.ts";
import { proposalFixture, repository } from "./helpers/proposal-fixture.ts";

function imageInput(fixture: {
  readonly source: string;
  readonly git: (...args: string[]) => string;
}): ImagePublicationInput {
  const tree = fixture.git("rev-parse", "HEAD^{tree}");
  const release: ReleasePublicationRecord = {
    schema: 1,
    id: `sha256:${"1".repeat(64)}`,
    repository,
    proposalId: `sha256:${"2".repeat(64)}`,
    tag: "v1.3.0",
    targetOid: fixture.source,
    notes: "notes",
    releaseName: "v1.3.0",
    expectedReleaseId: "release-1",
    landingSha: fixture.source,
    landingTree: tree,
    mergeMethod: "squash",
  };
  const build: ImageBuildInput = {
    repository,
    releaseId: "release-1",
    tag: "v1.3.0",
    targetOid: fixture.source,
    sourceTree: tree,
    dockerfile: "Dockerfile",
    platform: "linux/amd64",
    buildInputs: ["Dockerfile"],
    archiveSha256: "d".repeat(64),
    expectedDigest: `sha256:${"c".repeat(64)}`,
    imageRepository: "https://registry.example.test/team/widget",
    runtimeVersion: "1.3.0",
  };
  return { release, build };
}

function archive(input: ImagePublicationInput): ImageArchiveRecord {
  return { ...input.build, state: "archive-built" };
}

function manifest(input: ImagePublicationInput): ImageManifestRecord {
  return {
    repository: input.build.imageRepository,
    tag: input.build.tag,
    digest: input.build.expectedDigest,
    platform: input.build.platform,
    revisionLabel: `${input.build.releaseId}@${input.build.targetOid}`,
    runtimeVersion: input.build.runtimeVersion,
  };
}

function verification(input: ImagePublicationInput): ImageVerificationRecord {
  return {
    manifest: manifest(input),
    runtimeVersion: input.build.runtimeVersion,
    revisionLabel: `${input.build.releaseId}@${input.build.targetOid}`,
    platform: input.build.platform,
    cliSmoke: true,
  };
}

function controlledPorts(
  input: ImagePublicationInput,
  parent = "f".repeat(40),
): {
  readonly image: ImagePublicationPort;
  readonly release: ReleasePublicationPort;
  readonly sourceGit: ReleasePublicationGitPort;
} {
  const image: ImagePublicationPort = {
    capabilities: {
      build: true,
      upload: true,
      immutableTags: true,
      consistentReads: true,
      verify: true,
    },
    observeArchive: async () => ({ state: "present", value: archive(input) }),
    build: async () => {
      throw new Error("an existing exact archive must not be rebuilt");
    },
    observeManifest: async () => ({ state: "present", value: manifest(input) }),
    uploadManifest: async () => {
      throw new Error("an existing exact manifest must not be uploaded");
    },
    verify: async () => ({ ok: true, value: verification(input) }),
  };
  const release: ReleasePublicationPort = {
    capabilities: {
      createTag: true,
      publishRelease: true,
      immutableTags: true,
      consistentReads: true,
      humanMerge: true,
    },
    observeTag: async (): Promise<{
      readonly state: "present";
      readonly value: ReleaseTagRecord;
    }> => ({
      state: "present",
      value: {
        repository,
        tag: input.release.tag,
        objectSha: input.release.targetOid,
        commitSha: input.release.targetOid,
        peeled: true,
      },
    }),
    observeRelease: async (): Promise<{
      readonly state: "present";
      readonly value: VendorReleaseRecord;
    }> => ({
      state: "present",
      value: {
        id: input.release.expectedReleaseId ?? "release-1",
        repository,
        tag: input.release.tag,
        name: input.release.releaseName,
        body: input.release.notes,
        targetOid: input.release.targetOid,
        draft: false,
        prerelease: false,
        latest: false,
      },
    }),
    createTag: async () => {
      throw new Error("image reconciliation must not write a tag");
    },
    publishRelease: async () => {
      throw new Error("image reconciliation must not write a release");
    },
  };
  const sourceGit: ReleasePublicationGitPort = {
    readCommit: async (): Promise<ForgeCommit> => ({
      repository,
      sha: input.release.landingSha,
      tree: input.release.landingTree,
      parents: [parent],
      subject: "chore(release): v1.3.0",
      authorName: "Fixture",
      authorEmail: "fixture@example.invalid",
    }),
    isAncestor: async () => true,
  };
  return { image, release, sourceGit };
}

async function invoke(
  root: string,
  evidencePath: string,
  inputPath: string,
  enableWrites: boolean,
  runtime: Partial<Parameters<typeof runCli>[1]> = {},
): Promise<{ code: number; output: string; errors: string }> {
  let output = "";
  let errors = "";
  const code = await runCli(
    [
      "image",
      "--json",
      "--repository",
      repository,
      "--evidence",
      evidencePath,
      "--input",
      inputPath,
      ...(enableWrites ? ["--enable-writes"] : []),
    ],
    {
      ...runtime,
      cwd: root,
      env: runtime.env ?? {},
      stdout: (text) => {
        output += text;
      },
      stderr: (text) => {
        errors += text;
      },
    },
  );
  return { code, output, errors };
}

void test("M6 image arguments require exact paths and reject unknown options", () => {
  const parsed = parseImageArguments(["--input", "image.json", "--enable-writes", "--json"]);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.options.input, "image.json");
    assert.equal(parsed.options.enableWrites, true);
    assert.equal(parsed.options.json, true);
  }
  assert.equal(parseImageArguments(["--unknown"]).ok, false);
});

void test("M6 packaged composition disables images without publishImage", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const inputPath = join(fixture.root, "image-input.json");
    await writeFile(inputPath, JSON.stringify(imageInput(fixture)), "utf8");

    const result = await invoke(fixture.root, fixture.evidencePath, inputPath, true);

    assert.equal(result.code, 1);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).blockers[0].code, "IMAGE_DISABLED");
  } finally {
    await fixture.cleanup();
  }
});

void test("M6 packaged composition fails closed when registry guarantees are unproven", async () => {
  const fixture = await proposalFixture({
    versions: false,
    config: '{"publishImage":true}\n',
  });
  try {
    const inputPath = join(fixture.root, "image-input.json");
    await writeFile(inputPath, JSON.stringify(imageInput(fixture)), "utf8");

    const result = await invoke(fixture.root, fixture.evidencePath, inputPath, true);

    assert.equal(result.code, 1);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).blockers[0].code, "IMAGE_UNSUPPORTED");
  } finally {
    await fixture.cleanup();
  }
});

void test("M6 image CLI rejects malformed input without a raw stack trace", async () => {
  const fixture = await proposalFixture({
    versions: false,
    config: '{"publishImage":true}\n',
  });
  try {
    const inputPath = join(fixture.root, "image-input.json");
    await writeFile(inputPath, "{}\n", "utf8");

    const result = await invoke(fixture.root, fixture.evidencePath, inputPath, true);

    assert.equal(result.code, 1);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).blockers[0].code, "IMAGE_INPUT_INVALID");
  } finally {
    await fixture.cleanup();
  }
});

void test("M6 image CLI reuses an exact controlled archive and verified manifest", async () => {
  const fixture = await proposalFixture({
    versions: false,
    config: '{"publishImage":true}\n',
  });
  try {
    const local = createProposalPorts(fixture.root, repository, fixture.evidencePath);
    const prepared = await prepareProposal(local);
    assert.equal(prepared.ok, true);
    const generated = await local.proposal.generate({
      plan: prepared.plan,
      evidence: prepared.evidence,
      config: prepared.config,
      output: null,
    });
    assert.equal(generated.status, "proposed");
    const expected = makeImmutableProposal(
      generated.manifest,
      prepared.plan,
      releaseConfigDigest(prepared.config),
    );
    const target = "e".repeat(40);
    const original = imageInput(fixture);
    const receipt = {
      ...original.release,
      notes: expected.body,
      proposalId: expected.id,
      targetOid: target,
      landingSha: target,
      landingTree: expected.tree,
    };
    const input = {
      release: { ...receipt, id: releasePublicationId(receipt) },
      build: { ...original.build, targetOid: target, sourceTree: expected.tree },
    };
    const inputPath = join(fixture.root, "image-input.json");
    await writeFile(inputPath, JSON.stringify(input), "utf8");
    const ports = controlledPorts(input, fixture.source);

    const result = await invoke(fixture.root, fixture.evidencePath, inputPath, true, {
      image: ports.image,
      imageRelease: ports.release,
      imageSourceGit: ports.sourceGit,
      imageInput: input,
    });

    assert.equal(result.code, 0);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).status, "image-verified");
  } finally {
    await fixture.cleanup();
  }
});

void test("M6 a consistent remote receipt from an unrelated plan cannot validate the reviewed image", async () => {
  const fixture = await proposalFixture({ versions: false, config: '{"publishImage":true}\n' });
  try {
    const input = imageInput(fixture);
    const ports = controlledPorts(input);
    const result = await invoke(
      fixture.root,
      fixture.evidencePath,
      join(fixture.root, "image-input.json"),
      true,
      {
        image: ports.image,
        imageRelease: ports.release,
        imageSourceGit: ports.sourceGit,
        imageInput: input,
      },
    );
    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.output).blockers[0].code, "IMAGE_RELEASE_CONFLICT");
  } finally {
    await fixture.cleanup();
  }
});
