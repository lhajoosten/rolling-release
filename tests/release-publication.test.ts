import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { createProposalPorts } from "../src/cli/compose.ts";
import { prepareProposal } from "../src/application/propose-release.ts";
import { makeImmutableProposal, releaseConfigDigest } from "../src/domain/proposal/lifecycle.ts";
import { createSourcePublicationGitPort } from "../src/adapters/source/publication.ts";
import { proposalFixture } from "./helpers/proposal-fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";

import {
  authorizeLanding,
  matchesRelease,
  matchesTag,
  reconcilePublicationObservation,
} from "../src/domain/release/publication.ts";
import type { ImmutableProposalRecord } from "../src/domain/proposal/lifecycle.ts";
import type { ForgeCommit } from "../src/domain/forge/model.ts";
import { publishRelease, publishPreparedRelease } from "../src/application/publish-release.ts";
import type {
  PublicationWriteResult,
  ReleasePublicationCapabilities,
  ReleasePublicationPorts,
  ReleaseReleaseRequest,
  ReleaseTagRequest,
} from "../src/ports/publication.ts";
import type { PublicationObservation } from "../src/domain/release/publication.ts";
import type {
  GitHubSquashEvidence,
  ReleaseLandingEvidence,
  ReleasePublicationInput,
  ReleaseTagRecord,
  VendorReleaseRecord,
} from "../src/domain/release/publication.ts";

const repository = "acme/widget";
const baseline = "a".repeat(40);
const source = "b".repeat(40);
const proposalHead = "c".repeat(40);
const tree = "d".repeat(40);
const landing = "e".repeat(40);
const tagObject = "f".repeat(40);
const releaseId = "release-1";

const proposal: ImmutableProposalRecord = {
  schema: 1,
  id: `sha256:${"1".repeat(64)}`,
  repository,
  stream: "release/next",
  baseline: {
    kind: "stable-tag",
    reference: "v1.2.3",
    commitSha: baseline,
    version: "1.2.3",
  },
  source,
  producer: source,
  configDigest: `sha256:${"2".repeat(64)}`,
  planDigest: `sha256:${"3".repeat(64)}`,
  version: "1.3.0",
  head: proposalHead,
  tree,
  objectFormat: "sha1",
  state: "open",
  title: "chore(release): v1.3.0",
  body: "[v1.3.0] - [2026-12-30]\n---\n## Summary\nDeterministic.\n",
  files: [],
  inputs: [],
  treeEntries: [],
  manifestDigest: `sha256:${"4".repeat(64)}`,
};

function landingEvidence(): ReleaseLandingEvidence {
  return {
    provider: "azure-devops",
    repository,
    base: "main",
    head: proposalHead,
    sha: landing,
    tree,
    parents: [source, proposalHead],
    subject: proposal.title,
    body: null,
    mergeMethod: "merge",
    previousMain: source,
    merger: "maintainer",
    author: "alice",
    gitAuthor: { name: "Alice Example", email: "alice@example.invalid" },
    humanMerge: true,
    requiredChecks: ["lint"],
    checks: ["lint"],
    requiredApprovals: 1,
    approvals: [{ sha: proposalHead, actor: "reviewer" }],
    dismissedApprovals: false,
  };
}

function input(): ReleasePublicationInput {
  return { proposal, landing: landingEvidence(), expectedReleaseId: releaseId };
}

function commit(): ForgeCommit {
  return {
    repository,
    sha: landing,
    tree,
    parents: [source, proposalHead],
    subject: proposal.title,
    authorName: "Alice Example",
    authorEmail: "alice@example.invalid",
  };
}

const capabilities: ReleasePublicationCapabilities = {
  createTag: true,
  publishRelease: true,
  immutableTags: true,
  consistentReads: true,
  humanMerge: true,
};

function tagRecord(): ReleaseTagRecord {
  return {
    repository,
    tag: "v1.3.0",
    objectSha: tagObject,
    commitSha: landing,
    peeled: true,
  };
}

function releaseRecord(): VendorReleaseRecord {
  return {
    id: releaseId,
    repository,
    tag: "v1.3.0",
    name: "v1.3.0",
    body: proposal.body,
    targetOid: landing,
    draft: false,
    prerelease: false,
    latest: false,
  };
}

function ports(
  tagObservations: readonly PublicationObservation<ReleaseTagRecord>[],
  releaseObservations: readonly PublicationObservation<VendorReleaseRecord>[],
  tagCreate: (request: ReleaseTagRequest) => PublicationWriteResult<ReleaseTagRecord>,
  releaseCreate: (request: ReleaseReleaseRequest) => PublicationWriteResult<VendorReleaseRecord>,
): {
  readonly ports: ReleasePublicationPorts;
  readonly tagCreates: ReleaseTagRequest[];
  readonly releaseCreates: ReleaseReleaseRequest[];
} {
  const tagCreates: ReleaseTagRequest[] = [];
  const releaseCreates: ReleaseReleaseRequest[] = [];
  let tagIndex = 0;
  let releaseIndex = 0;
  return {
    tagCreates,
    releaseCreates,
    ports: {
      git: {
        readCommit: async () => commit(),
        isAncestor: async (ancestor, descendant) => {
          if (ancestor === source && descendant === source) return true;
          if (ancestor === source && descendant === landing) return true;
          if (ancestor === proposalHead && descendant === landing) return true;
          return false;
        },
      },
      publication: {
        capabilities,
        observeTag: async (): Promise<PublicationObservation<ReleaseTagRecord>> =>
          tagObservations[tagIndex++] ?? { state: "unknown" },
        observeRelease: async (): Promise<PublicationObservation<VendorReleaseRecord>> =>
          releaseObservations[releaseIndex++] ?? { state: "unknown" },
        createTag: async (request) => {
          tagCreates.push(request);
          return tagCreate(request);
        },
        publishRelease: async (request) => {
          releaseCreates.push(request);
          return releaseCreate(request);
        },
      },
    },
  };
}

void test("M5 valid human merge authorizes the exact landing and release identity", () => {
  const result = authorizeLanding(input(), proposal, commit(), {
    sourceToPrevious: true,
    previousToLanding: true,
    proposalToLanding: true,
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.tag, "v1.3.0");
    assert.equal(result.value.targetOid, landing);
    assert.equal(result.value.notes, proposal.body);
    assert.equal(result.value.expectedReleaseId, releaseId);
  }
});

function githubLandingEvidence(): Extract<ReleaseLandingEvidence, { readonly provider: "github" }> {
  const appLogin = "rolling-release-log[bot]";
  const appEmail = "356902848+rolling-release-log[bot]@users.noreply.github.com";
  const pullRequestNumber = 9;
  const appUser = { id: 356902848, login: appLogin, type: "Bot" as const };
  const squashMessage =
    proposal.title +
    " (#" +
    pullRequestNumber +
    ")\n\nCo-authored-by: " +
    appLogin +
    " <" +
    appEmail +
    ">";
  const github: GitHubSquashEvidence = {
    pullRequestNumber,
    squashMessage,
    pullRequestAuthor: appUser,
    commitAuthor: {
      ...appUser,
      name: appLogin,
      email: appEmail,
    },
    hasCurrentHeadChangesRequested: false,
  };
  return {
    ...landingEvidence(),
    provider: "github",
    mergeMethod: "squash",
    parents: [source],
    author: appLogin,
    gitAuthor: { name: appLogin, email: appEmail },
    requiredApprovals: 0,
    approvals: [],
    github,
  };
}

function githubLandingCommit(): ForgeCommit {
  return {
    ...commit(),
    parents: [source],
    authorName: "rolling-release-log[bot]",
    authorEmail: "356902848+rolling-release-log[bot]@users.noreply.github.com",
  };
}

void test("M5 exact GitHub squash with verified App identity passes under native zero-review canary policy", () => {
  const githubLanding = githubLandingEvidence();
  const result = authorizeLanding(
    { proposal, landing: githubLanding },
    proposal,
    githubLandingCommit(),
    {
      sourceToPrevious: true,
      previousToLanding: true,
      proposalToLanding: false,
    },
  );
  assert.equal(result.ok, true);
});

void test("M5 GitHub squash rejects mismatched PR suffix, App metadata, or current-head changes request", () => {
  const initial = githubLandingEvidence();
  const github = initial.github;
  const cases: readonly ReleaseLandingEvidence[] = [
    {
      ...initial,
      github: { ...github, pullRequestNumber: 8 },
    },
    {
      ...initial,
      github: { ...github, squashMessage: github.squashMessage.replace("(#9)", "(#8)") },
    },
    {
      ...initial,
      github: {
        ...github,
        squashMessage: github.squashMessage.replace(
          "rolling-release-log[bot] <356902848+rolling-release-log[bot]@users.noreply.github.com>",
          "Rolling Release <rolling-release@example.invalid>",
        ),
      },
    },
    {
      ...initial,
      github: {
        ...github,
        commitAuthor: { ...github.commitAuthor, id: 17 },
      },
    },
    {
      ...initial,
      github: { ...github, hasCurrentHeadChangesRequested: true },
    },
  ];
  for (const caseLanding of cases) {
    const result = authorizeLanding(
      { proposal, landing: caseLanding },
      proposal,
      githubLandingCommit(),
      {
        sourceToPrevious: true,
        previousToLanding: true,
        proposalToLanding: false,
      },
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.blocker.code, "LANDING_CONFLICT");
  }
});

void test("M5 contradictory landing evidence blocks before any publication", () => {
  const cases: readonly {
    readonly landing: ReleaseLandingEvidence;
    readonly commit: ForgeCommit | null;
    readonly code: string;
  }[] = [
    {
      landing: { ...landingEvidence(), sha: "abbreviated" },
      commit: commit(),
      code: "LANDING_INVALID",
    },
    {
      landing: { ...landingEvidence(), head: "abbreviated" },
      commit: commit(),
      code: "LANDING_INVALID",
    },
    {
      landing: { ...landingEvidence(), tree: "abbreviated" },
      commit: commit(),
      code: "LANDING_INVALID",
    },
    {
      landing: { ...landingEvidence(), previousMain: "abbreviated" },
      commit: commit(),
      code: "LANDING_INVALID",
    },
    {
      landing: { ...landingEvidence(), parents: ["abbreviated", proposalHead] },
      commit: commit(),
      code: "LANDING_INVALID",
    },
    {
      landing: { ...landingEvidence(), sha: "g".repeat(64) },
      commit: commit(),
      code: "LANDING_INVALID",
    },
    { landing: { ...landingEvidence(), head: source }, commit: commit(), code: "LANDING_CONFLICT" },
    {
      landing: { ...landingEvidence(), tree: baseline },
      commit: commit(),
      code: "LANDING_CONFLICT",
    },
    {
      landing: { ...landingEvidence(), parents: [proposalHead, source] },
      commit: commit(),
      code: "LANDING_CONFLICT",
    },
    {
      landing: { ...landingEvidence(), subject: "chore: wrong" },
      commit: commit(),
      code: "LANDING_CONFLICT",
    },
    { landing: { ...landingEvidence(), body: "body" }, commit: commit(), code: "LANDING_CONFLICT" },
    {
      landing: { ...landingEvidence(), humanMerge: false },
      commit: commit(),
      code: "LANDING_CONFLICT",
    },
    { landing: { ...landingEvidence(), checks: [] }, commit: commit(), code: "LANDING_CONFLICT" },
    {
      landing: {
        ...landingEvidence(),
        approvals: [{ sha: source, actor: "reviewer" }],
      },
      commit: commit(),
      code: "LANDING_CONFLICT",
    },
    {
      landing: landingEvidence(),
      commit: { ...commit(), authorName: "Mallory" },
      code: "LANDING_CONFLICT",
    },
    {
      landing: { ...landingEvidence(), author: "not valid!" },
      commit: commit(),
      code: "LANDING_CONFLICT",
    },
    { landing: landingEvidence(), commit: null, code: "LANDING_INVALID" },
  ];

  for (const item of cases) {
    const result = authorizeLanding({ proposal, landing: item.landing }, proposal, item.commit, {
      sourceToPrevious: true,
      previousToLanding: true,
      proposalToLanding: true,
    });
    assert.equal(result.ok, false, item.code);
    if (!result.ok) assert.equal(result.blocker.code, item.code);
  }
});

void test("M5 squash and solo policies require their own exact evidence", () => {
  const squash = {
    ...landingEvidence(),
    parents: [source],
    mergeMethod: "squash" as const,
    requiredApprovals: 0,
    approvals: [],
  };
  const result = authorizeLanding(
    { proposal, landing: squash },
    proposal,
    { ...commit(), parents: [source] },
    { sourceToPrevious: true, previousToLanding: true, proposalToLanding: false },
  );
  assert.equal(result.ok, true);

  const staleApproval = authorizeLanding(
    {
      proposal,
      landing: {
        ...landingEvidence(),
        approvals: [{ sha: source, actor: "reviewer" }],
        dismissedApprovals: true,
      },
    },
    proposal,
    commit(),
    { sourceToPrevious: true, previousToLanding: true, proposalToLanding: true },
  );
  assert.equal(staleApproval.ok, false);
});

void test("M5 tag and release matching rejects moved targets and publication flags", () => {
  assert.equal(matchesTag({ repository, tag: "v1.3.0", targetOid: landing }, tagRecord()), true);
  assert.equal(
    matchesTag(
      { repository, tag: "v1.3.0", targetOid: landing },
      { ...tagRecord(), commitSha: source },
    ),
    false,
  );
  assert.equal(
    matchesTag(
      { repository, tag: "v1.3.0", targetOid: landing },
      { ...tagRecord(), peeled: false },
    ),
    false,
  );
  assert.equal(
    matchesRelease(
      {
        repository,
        tag: "v1.3.0",
        targetOid: landing,
        notes: proposal.body,
        releaseName: "v1.3.0",
        expectedReleaseId: releaseId,
      },
      releaseRecord(),
    ),
    true,
  );
  assert.equal(
    matchesRelease(
      {
        repository,
        tag: "v1.3.0",
        targetOid: landing,
        notes: proposal.body,
        releaseName: "v1.3.0",
        expectedReleaseId: releaseId,
      },
      { ...releaseRecord(), draft: true },
    ),
    false,
  );
  assert.equal(
    matchesRelease(
      {
        repository,
        tag: "v1.3.0",
        targetOid: landing,
        notes: proposal.body,
        releaseName: "v1.3.0",
        expectedReleaseId: releaseId,
      },
      { ...releaseRecord(), latest: true },
    ),
    false,
  );
});

void test("M5 publication creates and verifies tag then release exactly once", async () => {
  const candidate = ports(
    [{ state: "absent" }, { state: "present", value: tagRecord() }],
    [{ state: "absent" }, { state: "present", value: releaseRecord() }],
    () => ({ status: "created", value: tagRecord() }),
    () => ({ status: "created", value: releaseRecord() }),
  );

  const result = await publishRelease(input(), proposal, candidate.ports, async () => true);

  assert.equal(result.status, "published");
  assert.equal(candidate.tagCreates.length, 1);
  assert.equal(candidate.releaseCreates.length, 1);
});

void test("M5 exact existing artifacts are reused without duplicate writes", async () => {
  const candidate = ports(
    [{ state: "present", value: tagRecord() }],
    [{ state: "present", value: releaseRecord() }],
    () => ({ status: "created", value: tagRecord() }),
    () => ({ status: "created", value: releaseRecord() }),
  );

  const result = await publishRelease(input(), proposal, candidate.ports, async () => true);

  assert.equal(result.status, "published");
  assert.equal(candidate.tagCreates.length, 0);
  assert.equal(candidate.releaseCreates.length, 0);
});

void test("M5 lost tag and release responses are read back without blind retries", async () => {
  const candidate = ports(
    [{ state: "absent" }, { state: "present", value: tagRecord() }],
    [{ state: "absent" }, { state: "present", value: releaseRecord() }],
    () => ({ status: "lost" }),
    () => ({ status: "lost" }),
  );

  const result = await publishRelease(input(), proposal, candidate.ports, async () => true);

  assert.equal(result.status, "published");
  assert.equal(candidate.tagCreates.length, 1);
  assert.equal(candidate.releaseCreates.length, 1);
});

void test("M5 conflicting tag stops before release creation", async () => {
  const candidate = ports(
    [{ state: "present", value: { ...tagRecord(), commitSha: source } }],
    [{ state: "absent" }],
    () => ({ status: "created", value: tagRecord() }),
    () => ({ status: "created", value: releaseRecord() }),
  );

  const result = await publishRelease(input(), proposal, candidate.ports, async () => true);

  assert.equal(result.status, "blocked");
  assert.equal(candidate.tagCreates.length, 0);
  assert.equal(candidate.releaseCreates.length, 0);
});

void test("M5 stale authority and unknown observations fail closed", async () => {
  const stale = ports(
    [{ state: "absent" }],
    [{ state: "absent" }],
    () => ({ status: "created", value: tagRecord() }),
    () => ({ status: "created", value: releaseRecord() }),
  );
  const staleResult = await publishRelease(input(), proposal, stale.ports, async () => false);
  assert.equal(staleResult.status, "blocked");
  assert.equal(stale.tagCreates.length, 0);

  const unknown = ports(
    [{ state: "unknown" }],
    [{ state: "absent" }],
    () => ({ status: "created", value: tagRecord() }),
    () => ({ status: "created", value: releaseRecord() }),
  );
  const unknownResult = await publishRelease(input(), proposal, unknown.ports, async () => true);
  assert.equal(unknownResult.status, "blocked");
  assert.equal(unknown.tagCreates.length, 0);
});

void test("M5 rejects stale ancestry, insufficient approvals, invalid IDs and artifact conflicts", () => {
  const ancestry = { sourceToPrevious: true, previousToLanding: true, proposalToLanding: true };
  const stale = authorizeLanding(input(), proposal, commit(), {
    ...ancestry,
    sourceToPrevious: false,
  });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.blocker.code, "LANDING_STALE");

  const noProposalAncestry = authorizeLanding(input(), proposal, commit(), {
    ...ancestry,
    proposalToLanding: false,
  });
  assert.equal(noProposalAncestry.ok, false);
  if (!noProposalAncestry.ok) assert.equal(noProposalAncestry.blocker.code, "LANDING_STALE");

  const insufficient = authorizeLanding(
    {
      proposal,
      landing: {
        ...landingEvidence(),
        requiredApprovals: 2,
        approvals: [
          { sha: proposalHead, actor: "reviewer" },
          { sha: proposalHead, actor: "reviewer" },
        ],
      },
    },
    proposal,
    commit(),
    ancestry,
  );
  assert.equal(insufficient.ok, false);
  if (!insufficient.ok) assert.equal(insufficient.blocker.code, "LANDING_CONFLICT");

  const invalidId = authorizeLanding(
    { proposal, landing: landingEvidence(), expectedReleaseId: " " },
    proposal,
    commit(),
    ancestry,
  );
  assert.equal(invalidId.ok, false);
  if (!invalidId.ok) assert.equal(invalidId.blocker.code, "LANDING_INVALID");

  const emptyId = authorizeLanding(
    { proposal, landing: landingEvidence(), expectedReleaseId: "" },
    proposal,
    commit(),
    ancestry,
  );
  assert.equal(emptyId.ok, false);
  if (!emptyId.ok) assert.equal(emptyId.blocker.code, "LANDING_INVALID");

  const modified = { ...proposal, version: "1.3" };
  const invalidVersion = authorizeLanding(
    { proposal: modified, landing: landingEvidence() },
    modified,
    commit(),
    ancestry,
  );
  assert.equal(invalidVersion.ok, false);
  if (!invalidVersion.ok) assert.equal(invalidVersion.blocker.code, "LANDING_INVALID");

  const closed = authorizeLanding(
    { proposal: { ...proposal, state: "closed" }, landing: landingEvidence() },
    proposal,
    commit(),
    ancestry,
  );
  assert.equal(closed.ok, false);
  if (!closed.ok) assert.equal(closed.blocker.code, "LANDING_CONFLICT");

  const identity = { repository, tag: "v1.3.0", targetOid: landing };
  assert.equal(matchesTag(identity, { ...tagRecord(), repository: "other/widget" }), false);
  assert.equal(matchesTag(identity, { ...tagRecord(), objectSha: "bad" }), false);
  assert.equal(matchesTag(identity, { ...tagRecord(), objectSha: "g".repeat(64) }), false);

  const releaseIdentity = {
    repository,
    tag: "v1.3.0",
    targetOid: landing,
    notes: proposal.body,
    releaseName: "v1.3.0",
    expectedReleaseId: releaseId,
  };
  assert.equal(matchesRelease(releaseIdentity, { ...releaseRecord(), prerelease: true }), false);
  assert.equal(matchesRelease(releaseIdentity, { ...releaseRecord(), id: " " }), false);
  assert.equal(matchesRelease(releaseIdentity, { ...releaseRecord(), id: "other" }), false);
  assert.equal(matchesRelease(releaseIdentity, { ...releaseRecord(), body: "changed" }), false);

  const unsupported = reconcilePublicationObservation({ state: "absent" }, () => true, {
    write: false,
    consistentReads: true,
  });
  assert.equal(unsupported.action, "blocked");
  if (unsupported.action === "blocked")
    assert.equal(unsupported.blocker.code, "PUBLICATION_UNSUPPORTED");
  const inconsistent = reconcilePublicationObservation({ state: "absent" }, () => true, {
    write: true,
    consistentReads: false,
  });
  assert.equal(inconsistent.action, "blocked");
  if (inconsistent.action === "blocked")
    assert.equal(inconsistent.blocker.code, "PUBLICATION_UNKNOWN");
  const conflict = reconcilePublicationObservation(
    { state: "present", value: tagRecord() },
    () => false,
    { write: true, consistentReads: true },
  );
  assert.equal(conflict.action, "blocked");
  if (conflict.action === "blocked") assert.equal(conflict.blocker.code, "PUBLICATION_CONFLICT");
});

void test("M5 main advancing before merge invalidates approval even with the same resulting tree", () => {
  const previousMain = "9".repeat(40);
  for (const mergeMethod of ["merge", "squash"] as const) {
    const parents = mergeMethod === "merge" ? [previousMain, proposalHead] : [previousMain];
    const changed = {
      ...input(),
      landing: { ...landingEvidence(), previousMain, parents, mergeMethod },
    };
    const result = authorizeLanding(
      changed,
      proposal,
      { ...commit(), parents },
      { sourceToPrevious: true, previousToLanding: true, proposalToLanding: true },
    );
    assert.equal(result.ok, false);
    assert.equal(result.blocker.code, "LANDING_STALE");
  }
});

void test("M5 an isolated frozen source can publish its reviewed landing after later main changes", async () => {
  for (const objectFormat of ["sha1", "sha256"] as const) {
    const fixture = await proposalFixture({ versions: false, objectFormat });
    try {
      const local = createProposalPorts(fixture.root, repository, fixture.evidencePath);
      const prepared = await prepareProposal(local);
      assert.equal(prepared.ok, true);
      const output = join(fixture.outputParent, "proposal");
      const generated = await local.proposal.generate({
        plan: prepared.plan,
        evidence: prepared.evidence,
        config: prepared.config,
        output,
      });
      assert.equal(generated.status, "proposed");
      const record = makeImmutableProposal(
        generated.manifest,
        prepared.plan,
        releaseConfigDigest(prepared.config),
      );
      const git = fixture.git;
      for (const file of record.files) {
        const oid = git("hash-object", "-w", join(output, file.path));
        git("update-index", "--add", "--cacheinfo", "100644", oid, file.path);
      }
      const releaseTree = git("write-tree");
      assert.equal(releaseTree, record.tree);
      git("read-tree", fixture.source);
      const reviewedHead = execFileSync("git", ["commit-tree", releaseTree, "-p", fixture.source], {
        cwd: fixture.root,
        encoding: "utf8",
        input: `${record.title}\n`,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Rolling Release",
          GIT_AUTHOR_EMAIL: "rolling-release@example.invalid",
          GIT_COMMITTER_NAME: "Rolling Release",
          GIT_COMMITTER_EMAIL: "rolling-release@example.invalid",
          GIT_AUTHOR_DATE: `${prepared.plan.date}T00:00:00Z`,
          GIT_COMMITTER_DATE: `${prepared.plan.date}T00:00:00Z`,
        },
      }).trim();
      assert.equal(reviewedHead, record.head);
      const landed = git("commit-tree", releaseTree, "-p", fixture.source, "-m", record.title);
      const later = git("commit-tree", releaseTree, "-p", landed, "-m", "docs(api): add examples");
      const landingInput: ReleasePublicationInput = {
        proposal: record,
        landing: {
          ...landingEvidence(),
          previousMain: fixture.source,
          head: record.head,
          sha: landed,
          tree: releaseTree,
          parents: [fixture.source],
          subject: record.title,
          mergeMethod: "squash",
          gitAuthor: { name: "Fixture", email: "fixture@example.invalid" },
          approvals: [{ actor: "reviewer", sha: record.head }],
        },
      };
      const tag = { ...tagRecord(), objectSha: landed, commitSha: landed };
      const release = { ...releaseRecord(), body: record.body, targetOid: landed };
      const controlled = ports(
        [{ state: "absent" }, { state: "present", value: tag }],
        [{ state: "absent" }, { state: "present", value: release }],
        () => ({ status: "lost" }),
        () => ({ status: "lost" }),
      );
      let headAtProvider = later;
      const authority = { readProtectedHead: async () => headAtProvider, check: async () => true };
      const useCase = {
        ...local,
        publication: controlled.ports.publication,
        publicationGit: createSourcePublicationGitPort(fixture.root, repository),
        authority,
      };
      const result = await publishPreparedRelease(useCase, landingInput, true);
      assert.equal(result.status, "published", JSON.stringify(result));
      assert.equal(controlled.tagCreates[0]?.targetOid, landed);
      assert.equal(controlled.releaseCreates.length, 1);
      headAtProvider = git(
        "commit-tree",
        releaseTree,
        "-p",
        fixture.source,
        "-p",
        landed,
        "-m",
        "chore(repo): merge unrelated branch",
      );
      const changed = await publishPreparedRelease(useCase, landingInput, true);
      assert.equal(changed.status, "blocked");
      assert.equal(changed.blockers[0]?.code, "LANDING_STALE");
      assert.equal(controlled.tagCreates.length, 1);
    } finally {
      await fixture.cleanup();
    }
  }
});

void test("M5 cannot count a blank or padded reviewer as a second approval", () => {
  for (const actor of [" ", "reviewer ", " reviewer"]) {
    const candidate = {
      ...landingEvidence(),
      requiredApprovals: 2,
      approvals: [
        { sha: proposalHead, actor: "reviewer" },
        { sha: proposalHead, actor },
      ],
    };
    const result = authorizeLanding({ proposal, landing: candidate }, proposal, commit(), {
      sourceToPrevious: true,
      previousToLanding: true,
      proposalToLanding: true,
    });
    assert.equal(result.ok, false);
  }
});

void test("M5 actor aliases and explicit automation identities cannot supply independent human review", () => {
  const initial = landingEvidence();
  for (const change of [
    { merger: "automation[bot]" },
    { merger: "helper[app]" },
    { merger: "a\nb" },
    { approvals: [{ sha: proposalHead, actor: "helper[bot]" }] },
    {
      requiredApprovals: 2,
      approvals: [...initial.approvals, { sha: proposalHead, actor: "REVIEWER" }],
    },
  ]) {
    const result = authorizeLanding(
      { proposal, landing: { ...initial, ...change } },
      proposal,
      commit(),
      { sourceToPrevious: true, previousToLanding: true, proposalToLanding: true },
    );
    assert.equal(result.ok, false, JSON.stringify(change));
  }
});

void test("M5 mismatching native tag object and release IDs cannot be replaced by a different readback", async () => {
  for (const stage of ["tag", "release"]) {
    const candidate = ports(
      [{ state: "absent" }, { state: "present", value: tagRecord() }],
      [{ state: "absent" }, { state: "present", value: releaseRecord() }],
      () => ({
        status: "created",
        value: stage === "tag" ? { ...tagRecord(), objectSha: source } : tagRecord(),
      }),
      () => ({ status: "existing", value: { ...releaseRecord(), id: "different" } }),
    );
    const result = await publishRelease(
      { proposal, landing: landingEvidence() },
      proposal,
      candidate.ports,
      async () => true,
    );
    assert.equal(result.status, "blocked", stage);
    assert.equal(result.blockers[0]?.code, "PUBLICATION_CONFLICT");
    assert.equal(candidate.releaseCreates.length, stage === "tag" ? 0 : 1);
  }
});

void test("M5 a provider without vendor publication cannot create an orphan release tag", async () => {
  const candidate = ports(
    [{ state: "absent" }, { state: "present", value: tagRecord() }],
    [{ state: "absent" }],
    () => ({ status: "created", value: tagRecord() }),
    () => ({ status: "denied" }),
  );
  const publication = {
    ...candidate.ports.publication,
    capabilities: { ...capabilities, publishRelease: false },
  };
  const result = await publishRelease(
    input(),
    proposal,
    { ...candidate.ports, publication },
    async () => true,
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "PUBLICATION_UNSUPPORTED");
  assert.equal(candidate.tagCreates.length, 0);
});

void test("M5 authority lost during an existing release read invalidates replay", async () => {
  const candidate = ports(
    [{ state: "present", value: tagRecord() }],
    [{ state: "present", value: releaseRecord() }],
    () => ({ status: "denied" }),
    () => ({ status: "denied" }),
  );
  let authorized = true;
  const publication = {
    ...candidate.ports.publication,
    observeRelease: async () => {
      authorized = false;
      return { state: "present" as const, value: releaseRecord() };
    },
  };
  const result = await publishRelease(
    input(),
    proposal,
    { ...candidate.ports, publication },
    async () => authorized,
  );
  assert.equal(result.status, "blocked");
  assert.equal(result.blockers[0]?.code, "LANDING_STALE");
  assert.equal(candidate.releaseCreates.length, 0);
});

void test("GitHub replay requires the sealed tag and release without CI artifacts or writes", async () => {
  for (const missing of ["none", "tag", "release"]) {
    const candidate = ports(
      [missing === "tag" ? { state: "absent" } : { state: "present", value: tagRecord() }],
      [missing === "release" ? { state: "absent" } : { state: "present", value: releaseRecord() }],
      () => ({ status: "created", value: tagRecord() }),
      () => ({ status: "created", value: releaseRecord() }),
    );
    const result = await publishRelease(
      { proposal, landing: githubLandingEvidence(), expectedReleaseId: releaseId },
      proposal,
      {
        ...candidate.ports,
        git: { ...candidate.ports.git, readCommit: async () => githubLandingCommit() },
      },
      async () => true,
    );
    assert.equal(result.status, missing === "none" ? "published" : "blocked");
    assert.deepEqual(candidate.tagCreates, []);
    assert.deepEqual(candidate.releaseCreates, []);
  }
});
