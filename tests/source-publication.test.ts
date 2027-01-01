import assert from "node:assert/strict";
import test from "node:test";

import {
  createSourcePublicationAuthorityPort,
  createSourcePublicationGitPort,
  createSourcePublicationPort,
} from "../src/adapters/source/publication.ts";
import { publicationInput } from "./helpers/publication-fixture.ts";
import { proposalFixture, repository } from "./helpers/proposal-fixture.ts";

void test("M5 Source publication adapter exposes only fail-closed outcomes", async () => {
  const publication = createSourcePublicationPort();
  const authority = createSourcePublicationAuthorityPort();

  assert.equal(publication.capabilities.createTag, false);
  assert.equal(publication.capabilities.publishRelease, false);
  assert.equal(publication.capabilities.immutableTags, false);
  assert.deepEqual(await publication.observeTag({ repository, tag: "v1.3.0" }), {
    state: "unknown",
    detail: "Hosted publication is not qualified.",
  });
  assert.deepEqual(await publication.observeRelease({ repository, tag: "v1.3.0" }), {
    state: "unknown",
    detail: "Hosted publication is not qualified.",
  });
  assert.deepEqual(
    await publication.createTag({
      repository,
      tag: "v1.3.0",
      targetOid: "a".repeat(40),
      idempotencyKey: "key",
    }),
    { status: "denied", detail: "Hosted publication is not qualified." },
  );
  assert.deepEqual(
    await publication.publishRelease({
      repository,
      tag: "v1.3.0",
      name: "v1.3.0",
      body: "notes",
      targetOid: "a".repeat(40),
      expectedReleaseId: null,
      idempotencyKey: "key",
    }),
    { status: "denied", detail: "Hosted publication is not qualified." },
  );
  assert.equal(
    await authority.check({
      repository,
      landingSha: "a".repeat(40),
      previousMain: "b".repeat(40),
      protectedHead: "a".repeat(40),
      evidence: publicationInput(),
    }),
    false,
  );
});

void test("M5 Source Git adapter corroborates native commits and ancestry", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const git = createSourcePublicationGitPort(fixture.root, repository);
    const baseline = fixture.git("rev-parse", "v1.2.3^{commit}");
    const commit = await git.readCommit(fixture.source);

    assert.notEqual(commit, null);
    if (commit !== null) {
      assert.equal(commit.repository, repository);
      assert.equal(commit.sha, fixture.source);
      assert.equal(commit.tree, fixture.git("rev-parse", "HEAD^{tree}"));
    }
    assert.equal(await git.isAncestor(baseline, fixture.source), true);
    assert.equal(await git.readCommit("abbreviated"), null);
  } finally {
    await fixture.cleanup();
  }
});
