import assert from "node:assert/strict";
import test from "node:test";
import { parseReleaseConfig } from "../src/domain/config/release-config.ts";
import {
  baselineReport,
  missingBaseline,
  parseStableTag,
  stableTags,
  unavailableBaseline,
} from "../src/domain/doctor/baseline.ts";
import {
  consistentSourceLock,
  missingPinReport,
  ambiguousPinReport,
  selectedPinReport,
  sourceReferences,
  uniqueSourceReferences,
} from "../src/domain/doctor/pin.ts";
import {
  blockersFor,
  evaluateCiIdentity,
  evaluateManifests,
  evaluateProtection,
  evaluateReleaseBranch,
  evaluateWriteScope,
  parseTrust,
  sortBlockers,
} from "../src/domain/doctor/policy.ts";
import { makeBlocker } from "../src/domain/doctor/model.ts";
import {
  decodeBranchRules,
  decodeReleases,
  decodeRepositoryMetadata,
  decodeTagRules,
  metadataReport,
} from "../src/domain/doctor/validation.ts";
import type { BranchRuleReport, CiIdentityObservation } from "../src/domain/doctor/model.ts";
import type { RepositoryMetadata } from "../src/domain/doctor/validation.ts";

const repository = "acme/widget";
const branchRule: BranchRuleReport = {
  pattern: "main",
  requirePull: true,
  requiredChecks: ["required"],
  requireUpToDate: true,
  requireLinearHistory: true,
  requiredApprovals: 0,
  dismissStaleApprovals: true,
};
const ciIdentity: CiIdentityObservation = {
  kind: "source",
  detected: true,
  actor: "release-bot",
  repository,
  sourceRepository: repository,
  jobId: "job",
  ref: "refs/heads/main",
  sourceRef: "refs/heads/main",
  event: "push",
  sourceRevision: "a".repeat(40),
  contextRevision: "a".repeat(40),
  trust: "protected",
  protectedInvocation: true,
  credentialPresent: true,
};

const providerMetadata: RepositoryMetadata = {
  id: "repo",
  owner: "acme",
  name: "widget",
  visibility: "public",
  objectFormat: "sha1",
  defaultBranch: "main",
  archived: false,
  viewerCanAdminister: true,
  branches: ["main", "release/next"],
};

function manifest(path: string, content?: string) {
  return { path, content: content ?? (path.endsWith("package.json") ? "{}" : "") };
}

void test("Given invalid configuration, When parsed, Then the exact schema boundary fails closed", () => {
  assert.throws(() => parseReleaseConfig("{"), /Invalid JSON in \.rolling-release\/config\.json/u);
  assert.throws(() => parseReleaseConfig("[]"), /Expected an object/u);
  assert.throws(() => parseReleaseConfig('{"unknown":true}'), /Unknown setting/u);
  assert.throws(() => parseReleaseConfig('{"publishImage":"yes"}'), /publishImage/u);
  assert.deepEqual(parseReleaseConfig(null), { autoCorrectPrTitle: true });
});

void test("Given stable tags, When classified and sorted, Then only strict v-tags participate in descending order", () => {
  assert.equal(parseStableTag("v1.2.3")?.join("."), "1.2.3");
  assert.equal(parseStableTag("v01.2.3"), null);
  assert.equal(parseStableTag("release/1.2.3"), null);
  assert.deepEqual(
    stableTags([
      { name: "v1.2.3", commitSha: "a".repeat(40) },
      { name: "v1.10.0", commitSha: "b".repeat(40) },
      { name: "v1.2.3", commitSha: "c".repeat(40) },
      { name: "nightly", commitSha: "d".repeat(40) },
    ]).map((tag) => tag.name),
    ["v1.10.0", "v1.2.3", "v1.2.3"],
  );
  assert.equal(unavailableBaseline().status, "unavailable");
  assert.equal(missingBaseline().status, "missing");
  assert.deepEqual(baselineReport("stable-tag", "v1.2.3", "a".repeat(40), true), {
    status: "ok",
    kind: "stable-tag",
    reference: "v1.2.3",
    commitSha: "a".repeat(40),
    reachable: true,
  });
  assert.equal(
    baselineReport("start-sha", "a".repeat(40), "a".repeat(40), false).status,
    "unreachable",
  );
});

void test("Given Source pins and locks, When evaluated, Then references and lock consistency stay exact", () => {
  const commit = "a".repeat(40);
  const references = sourceReferences([
    {
      path: "b.ts",
      content: `import { rollingRelease } from 'src:lhajoosten/rolling-release@${commit}/b.ts'\n`,
    },
    {
      path: "a.ts",
      content: `import { rollingRelease } from 'src:lhajoosten/rolling-release@${commit}/a.ts'\n`,
    },
  ]);
  assert.deepEqual(uniqueSourceReferences(references), [
    { repository: "lhajoosten/rolling-release", commitSha: commit, workflowPath: "b.ts" },
  ]);
  assert.deepEqual(
    sourceReferences([
      {
        path: "a.ts",
        content: `import { rollingRelease } from 'src:lhajoosten/rolling-release@${commit}/first'\n`,
      },
      {
        path: "a.ts",
        content: `import { rollingRelease } from 'src:lhajoosten/rolling-release@${commit}/second'\n`,
      },
    ]).map((reference) => reference.workflowPath),
    ["a.ts", "a.ts"],
  );
  assert.deepEqual(missingPinReport(false), {
    status: "missing",
    repository: null,
    commitSha: null,
    workflowPath: null,
    lockPresent: false,
    lockConsistent: false,
    reachable: true,
  });
  assert.equal(ambiguousPinReport(true).status, "ambiguous");
  const reference = references[0];
  assert.ok(reference);
  assert.equal(selectedPinReport(reference, true, true, false).status, "unreachable");
  assert.equal(selectedPinReport(reference, true, false, true).status, "lock-mismatch");
  assert.equal(selectedPinReport(reference, true, true, true).status, "reachable");
  assert.equal(consistentSourceLock(null, "lhajoosten/rolling-release", commit), false);
  assert.equal(consistentSourceLock("{", "lhajoosten/rolling-release", commit), false);
  const consistentLock = (value: unknown) =>
    consistentSourceLock(JSON.stringify(value), "lhajoosten/rolling-release", commit);
  assert.equal(consistentLock(null), false);
  assert.equal(consistentLock({ version: 2 }), false);
  assert.equal(consistentLock({ version: 1 }), false);
  assert.equal(consistentLock({ version: 1, imports: [] }), false);
  assert.equal(consistentLock({ version: 1, imports: {} }), false);
  assert.equal(
    consistentLock({
      version: 1,
      imports: {
        [`lhajoosten/rolling-release@${commit}`]: {
          commit: "b".repeat(40),
          tree: "d".repeat(40),
          hash: "sha256:" + "e".repeat(64),
        },
      },
    }),
    false,
  );
  assert.equal(
    consistentLock({
      version: 1,
      imports: {
        [`lhajoosten/rolling-release@${commit}`]: {
          commit,
          tree: "short",
          hash: "sha256:" + "e".repeat(64),
        },
      },
    }),
    false,
  );
  assert.equal(
    consistentLock({
      version: 1,
      imports: {
        [`lhajoosten/rolling-release@${commit}`]: {
          commit,
          tree: "d".repeat(64),
          hash: "sha256:" + "e".repeat(64),
        },
      },
    }),
    false,
  );
  assert.equal(
    consistentLock({
      version: 1,
      imports: {
        [`lhajoosten/rolling-release@${commit}`]: { commit, tree: "d".repeat(40), hash: "md5:abc" },
      },
    }),
    false,
  );
  assert.equal(
    consistentLock({
      version: 1,
      imports: {
        [`lhajoosten/rolling-release@${commit}`]: {
          commit,
          tree: "d".repeat(40),
          hash: "sha256:" + "e".repeat(64),
        },
      },
    }),
    true,
  );
});

void test("Given provider payloads, When decoded, Then malformed fields fail closed without coercion", () => {
  const validMetadata = {
    id: "repo",
    owner: "acme",
    name: "widget",
    visibility: "public",
    objectFormat: "sha1",
    defaultBranch: "main",
    archived: false,
    viewerCanAdminister: true,
    branches: ["main"],
  };
  const decoded = decodeRepositoryMetadata(validMetadata);
  assert.deepEqual(decoded, validMetadata);
  assert.deepEqual(metadataReport(decoded ?? {}), {
    id: "repo",
    owner: "acme",
    name: "widget",
    visibility: "public",
    objectFormat: "sha1",
    defaultBranch: "main",
    archived: false,
    viewerCanAdminister: true,
  });
  for (const field of Object.keys(validMetadata).filter((key) => key !== "branches"))
    assert.equal(decodeRepositoryMetadata({ ...validMetadata, [field]: undefined }), null, field);
  assert.equal(decodeRepositoryMetadata({ ...validMetadata, branches: ["main", 1] }), null);
  assert.equal(decodeRepositoryMetadata([]), null);

  const validRule = {
    pattern: "main",
    requirePull: true,
    requiredChecks: ["check"],
    requireUpToDate: true,
    requireLinearHistory: true,
    requiredApprovals: 0,
    dismissStaleApprovals: true,
  };
  assert.deepEqual(decodeBranchRules([validRule]), [validRule]);
  for (const field of Object.keys(validRule))
    assert.equal(decodeBranchRules([{ ...validRule, [field]: undefined }]), null, field);
  assert.equal(decodeBranchRules({}), null);
  assert.equal(decodeBranchRules([[validRule]]), null);
  assert.deepEqual(decodeTagRules([{ pattern: "v*" }]), [{ pattern: "v*" }]);
  assert.equal(decodeTagRules([{ pattern: "" }]), null);
  assert.equal(decodeTagRules([{}]), null);

  const validRelease = {
    tag: "v1.2.3",
    targetOid: "a".repeat(40),
    draft: false,
    prerelease: false,
  };
  assert.deepEqual(decodeReleases([validRelease]), [validRelease]);
  for (const field of Object.keys(validRelease))
    assert.equal(decodeReleases([{ ...validRelease, [field]: undefined }]), null, field);
  assert.equal(decodeReleases([{ ...validRelease, targetOid: "short" }]), null);
  assert.equal(decodeReleases({}), null);
});

void test("Given provider observations, When evaluated, Then branch, protection, scope, CI and manifests block exactly", () => {
  assert.deepEqual(blockersFor([null, "PIN_MISSING", "PIN_MISSING"]), [makeBlocker("PIN_MISSING")]);
  assert.deepEqual(
    sortBlockers([makeBlocker("PIN_MISSING"), makeBlocker("CONFIG_INVALID")]).map(
      (blocker) => blocker.code,
    ),
    ["CONFIG_INVALID", "PIN_MISSING"],
  );
  assert.deepEqual(
    sortBlockers([
      makeBlocker("PIN_MISSING"),
      { ...makeBlocker("PIN_MISSING"), area: "ci-identity" },
      { ...makeBlocker("PIN_MISSING"), area: "baseline", message: "b" },
      { ...makeBlocker("PIN_MISSING"), area: "baseline", message: "a" },
    ]).map((blocker) => `${blocker.area}:${blocker.message}`),
    [
      "baseline:a",
      "baseline:b",
      "ci-identity:No Rolling Release source pin was found in the workflow imports.",
      "pin:No Rolling Release source pin was found in the workflow imports.",
    ],
  );
  assert.equal(parseTrust("protected"), "protected");
  assert.equal(parseTrust("trusted"), "trusted");
  assert.equal(parseTrust("other"), "unknown");
  assert.equal(parseTrust(undefined), "unknown");

  assert.deepEqual(evaluateReleaseBranch(null).blockers, ["RELEASE_BRANCH_MISSING"]);
  assert.deepEqual(
    evaluateReleaseBranch({
      ...providerMetadata,
      defaultBranch: "trunk",
      branches: ["main"],
    }).blockers,
    ["RELEASE_BRANCH_NOT_DEFAULT"],
  );
  assert.deepEqual(evaluateReleaseBranch({ ...providerMetadata, branches: [] }).blockers, [
    "RELEASE_BRANCH_MISSING",
  ]);

  assert.deepEqual(evaluateProtection("main", null, null).blockers, [
    "MAIN_PROTECTION_MISSING",
    "TAG_PROTECTION_MISSING",
  ]);
  assert.deepEqual(
    evaluateProtection(
      "main",
      [{ ...branchRule, requireUpToDate: false, requireLinearHistory: false }],
      [{ pattern: "release*" }],
    ).blockers,
    ["MAIN_REQUIRE_UP_TO_DATE_MISSING", "MAIN_LINEAR_HISTORY_MISSING", "TAG_PROTECTION_MISSING"],
  );
  assert.deepEqual(
    evaluateProtection("main", [{ ...branchRule, pattern: "release/*" }], [{ pattern: "v*" }])
      .blockers,
    ["MAIN_PROTECTION_MISSING"],
  );
  assert.deepEqual(evaluateProtection("main", [branchRule], [{ pattern: "v*" }]).blockers, []);

  const writeScopeContext = {
    repository,
    headSha: "a".repeat(40),
    branches: ["main", "release/next"],
  };
  assert.equal(
    evaluateWriteScope(null, ciIdentity, writeScopeContext).blocker,
    "BRANCH_WRITE_SCOPE_MISSING",
  );
  assert.equal(
    evaluateWriteScope(
      {
        ...providerMetadata,
        viewerCanAdminister: false,
        branches: ["main", "release/next"],
      },
      ciIdentity,
      writeScopeContext,
    ).blocker,
    "BRANCH_WRITE_SCOPE_MISSING",
  );
  assert.equal(
    evaluateWriteScope(
      {
        ...providerMetadata,
        archived: true,
        viewerCanAdminister: true,
        branches: ["main", "release/next"],
      },
      ciIdentity,
      writeScopeContext,
    ).blocker,
    "BRANCH_WRITE_SCOPE_MISSING",
  );
  assert.equal(
    evaluateWriteScope(
      {
        ...providerMetadata,
        branches: ["main", "release/next"],
      },
      ciIdentity,
      writeScopeContext,
    ).blocker,
    null,
  );
  assert.equal(
    evaluateWriteScope(
      { ...providerMetadata, branches: ["main", "release/next"] },
      { ...ciIdentity, sourceRevision: "d".repeat(40), contextRevision: "d".repeat(40) },
      writeScopeContext,
    ).blocker,
    "BRANCH_WRITE_SCOPE_MISSING",
  );

  const ciHeadSha = "a".repeat(40);
  assert.equal(
    evaluateCiIdentity({ ...ciIdentity, detected: false }, repository, ciHeadSha).blocker,
    "CI_IDENTITY_MISSING",
  );
  assert.equal(
    evaluateCiIdentity({ ...ciIdentity, repository: "other" }, repository, ciHeadSha).blocker,
    "CI_IDENTITY_REPOSITORY_MISMATCH",
  );
  assert.equal(
    evaluateCiIdentity({ ...ciIdentity, trust: "unknown" }, repository, ciHeadSha).blocker,
    "CI_IDENTITY_UNVERIFIED",
  );
  assert.equal(evaluateCiIdentity(ciIdentity, repository, ciHeadSha).blocker, null);
  assert.equal(
    evaluateCiIdentity(
      { ...ciIdentity, sourceRevision: "d".repeat(40), contextRevision: "d".repeat(40) },
      repository,
      ciHeadSha,
    ).blocker,
    "CI_IDENTITY_UNVERIFIED",
  );

  assert.equal(evaluateManifests([], {}).blocker, "MANIFESTS_MISSING");
  assert.equal(
    evaluateManifests(
      [manifest("b/package.json"), manifest("a/package.json"), manifest("a/package.json")],
      { node: "web" },
    ).blocker,
    "MANIFESTS_MISSING",
  );
  assert.deepEqual(
    evaluateManifests([manifest("b/package.json"), manifest("a/package.json")], { node: "web" })
      .manifests.files,
    ["a/package.json", "b/package.json"],
  );
  assert.equal(evaluateManifests([manifest("web/package.json")], { node: "web" }).blocker, null);
  assert.equal(
    evaluateManifests([manifest("backend/api/pyproject.toml"), manifest("engine/Cargo.toml")], {
      python: "backend/api",
      cargo: "engine",
    }).blocker,
    null,
  );
  assert.equal(
    evaluateManifests([manifest("backend/api/pyproject.toml")], { cargo: "engine" }).blocker,
    "MANIFESTS_MISSING",
  );

  // Content validation: a supported manifest is only accepted when it parses.
  assert.equal(
    evaluateManifests([manifest("package.json", "{not json")], {}).blocker,
    "MANIFESTS_INVALID",
  );
  assert.equal(evaluateManifests([manifest("package.json", "")], {}).blocker, "MANIFESTS_INVALID");
  assert.equal(
    evaluateManifests([manifest("Cargo.toml", "this is not toml ===")], {}).blocker,
    "MANIFESTS_INVALID",
  );
  assert.equal(
    evaluateManifests([manifest("pyproject.toml", '[project]\nname = "x"\n')], {}).blocker,
    null,
  );
  assert.equal(
    evaluateManifests([manifest("web/package.json", "{broken")], { node: "web" }).blocker,
    "MANIFESTS_INVALID",
  );
  // A valid manifest does not excuse a required one that is absent.
  assert.equal(
    evaluateManifests([manifest("package.json")], { node: "web" }).blocker,
    "MANIFESTS_MISSING",
  );
});
