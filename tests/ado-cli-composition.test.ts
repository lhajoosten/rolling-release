import assert from "node:assert/strict";
import test from "node:test";

import {
  createAdoPublicationProviderPorts,
  createPublicationUseCasePorts,
} from "../src/cli/compose.ts";
import { publicationInput } from "./helpers/publication-fixture.ts";
import type {
  ReleasePublicationAuthorityPort,
  ReleasePublicationGitPort,
} from "../src/ports/publication.ts";

const repository = "acme/project/widget";
const options = {
  organization: "acme",
  project: "project",
  projectId: "11111111-2222-3333-4444-555555555555",
  repositoryId: "66666666-7777-8888-9999-aaaaaaaaaaaa",
  repository,
  feedId: "77777777-8888-9999-aaaa-bbbbbbbbbbbb",
  packageName: "rolling-release-release",
  expectedBuildServiceId: "01234567-0123-0123-0123-012345678901",
};

const authority: ReleasePublicationAuthorityPort = {
  readProtectedHead: async () => null,
  check: async () => false,
};
const git: ReleasePublicationGitPort = {
  readCommit: async () => null,
  isAncestor: async () => false,
};

void test("ADO CLI composition stays fail-closed without a native provider bundle", async () => {
  const ports = createPublicationUseCasePorts(
    "/tmp/ado-publication-fixture",
    repository,
    "/tmp/ado-evidence.json",
    { ROLLING_RELEASE_PROVIDER: "ado" },
    { provider: "ado" },
  );

  assert.equal(ports.publication.capabilities.createTag, false);
  assert.equal(ports.publication.capabilities.publishRelease, false);
  assert.equal(ports.publication.capabilities.immutableTags, false);
  assert.equal(ports.publication.capabilities.consistentReads, false);
  assert.equal(ports.publication.capabilities.humanMerge, false);
  assert.equal(await ports.authority.readProtectedHead(repository), null);
  assert.equal(
    await ports.authority.check({
      repository,
      landingSha: "a".repeat(40),
      previousMain: "b".repeat(40),
      protectedHead: "c".repeat(40),
      evidence: publicationInput(),
    }),
    false,
  );
});

void test("ADO bundle builder requires and preserves native authority and Git ports", () => {
  const bundle = createAdoPublicationProviderPorts(options, authority, git);
  const ports = createPublicationUseCasePorts(
    "/tmp/ado-publication-fixture",
    repository,
    "/tmp/ado-evidence.json",
    { ROLLING_RELEASE_PROVIDER: "ado" },
    { provider: "ado", adoPublication: bundle },
  );

  assert.equal(ports.publication, bundle.publication);
  assert.equal(ports.publicationGit, git);
  assert.equal(ports.authority, authority);
  assert.deepEqual(ports.publication.capabilities, {
    createTag: true,
    publishRelease: true,
    immutableTags: true,
    consistentReads: true,
    humanMerge: true,
  });
});
