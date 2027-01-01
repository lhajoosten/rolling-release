import assert from "node:assert/strict";
import { test } from "node:test";
import { runDoctor } from "../src/application/doctor.ts";
import type {
  CiIdentityProbe,
  DoctorPorts,
  GitSnapshot,
  ManifestFile,
  ProbeResult,
  RegistryProbe,
} from "../src/ports/doctor.ts";

const repository = "acme/widget";
const pinCommit = "a".repeat(40);
const tagCommit = "b".repeat(40);
const headCommit = "c".repeat(40);
const clock = { now: () => new Date("2026-12-30T12:00:00.000Z") };

const metadata = {
  id: "repo-id",
  owner: "acme",
  name: "widget",
  visibility: "public",
  objectFormat: "sha1",
  defaultBranch: "main",
  archived: false,
  viewerCanAdminister: true,
  branches: ["main", "release/next"],
};
const branchRule = {
  pattern: "main",
  requirePull: true,
  requiredChecks: ["hidden:lint-gate/scan"],
  requireUpToDate: true,
  skippedCountsAsPassed: false,
  requiredApprovals: 0,
  requireCodeOwnerApproval: false,
  dismissStaleApprovals: true,
  requireLinearHistory: true,
  requireConversationResolution: false,
};
const tagRules = [{ pattern: "v*" }];

const workflow = {
  path: ".source/workflows/rolling-release.ts",
  content:
    "import { rollingRelease } from 'src:lhajoosten/rolling-release@" +
    pinCommit +
    "/.source/rolling-release.ts'\nexport default rollingRelease({ revision: '" +
    pinCommit +
    "' })\n",
};
const lock = JSON.stringify({
  version: 1,
  imports: {
    [`lhajoosten/rolling-release@${pinCommit}`]: {
      commit: pinCommit,
      tree: "d".repeat(40),
      hash: "sha256:" + "e".repeat(64),
    },
  },
});

const ciIdentity: CiIdentityProbe = {
  kind: "source",
  detected: true,
  actor: "lhajoosten",
  repository,
  sourceRepository: repository,
  jobId: "fixture-job",
  ref: "refs/heads/main",
  sourceRef: "refs/heads/main",
  event: "push",
  sourceRevision: headCommit,
  contextRevision: headCommit,
  trust: "protected",
  protectedInvocation: true,
  credentialPresent: true,
};

function validManifestContent(path: string): string {
  return path.endsWith("package.json") ? "{}" : "";
}

function createPorts() {
  const calls: string[] = [];
  let config: string | null = '{"publishImage": false}';
  let legacyReview = false;
  let manifests: ManifestFile[] = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"].map(
    (path) => ({ path, content: validManifestContent(path) }),
  );
  let workflows = [workflow];
  let lockText: string | null = lock;
  let gitSnapshot: GitSnapshot = {
    ok: true,
    reason: null,
    currentBranch: "main",
    headSha: headCommit,
    tags: [{ name: "v1.3.3", commitSha: tagCommit }],
  };
  let branchCommit: string | null = headCommit;
  let ancestors = new Set<string>([`${tagCommit}:${headCommit}`]);
  let gitCommitExists = true;
  let forgeSupported = true;
  let provider: ProbeResult<unknown> = { ok: true, value: metadata };
  let rules: ProbeResult<unknown> = { ok: true, value: [branchRule] };
  let tags: ProbeResult<unknown> = { ok: true, value: tagRules };
  let releaseList: ProbeResult<unknown> = {
    ok: true,
    value: [{ tag: "v1.3.3", targetOid: tagCommit, draft: false, prerelease: false }],
  };
  let forgeCommit: ProbeResult<"exists" | "missing"> = { ok: true, value: "exists" };
  let forgeTree: ProbeResult<string> = { ok: true, value: "d".repeat(40) };
  let ci = ciIdentity;
  let registry: RegistryProbe = {
    enabled: false,
    status: "disabled",
    repository: null,
    credentialPresent: false,
  };

  const ports: DoctorPorts = {
    repository,
    provider: "source",
    workspace: {
      async readConfig() {
        calls.push("workspace.readConfig");
        return config;
      },
      async readSourceEvidence() {
        calls.push("workspace.readSourceEvidence");
        return { workflows, lock: lockText };
      },
      async hasLegacyReview() {
        calls.push("workspace.hasLegacyReview");
        return legacyReview;
      },
      async readManifests() {
        calls.push("workspace.readManifests");
        return manifests;
      },
    },
    git: {
      async readSnapshot() {
        calls.push("git.readSnapshot");
        return gitSnapshot;
      },
      async branchCommit() {
        calls.push("git.branchCommit");
        return branchCommit;
      },
      async isAncestor(ancestor: string, descendant: string) {
        calls.push(`git.isAncestor:${ancestor}:${descendant}`);
        return ancestors.has(`${ancestor}:${descendant}`);
      },
      async commitExists() {
        calls.push("git.commitExists");
        return gitCommitExists;
      },
    },
    forge: {
      kind: "source",
      get supported() {
        return forgeSupported;
      },
      async readRepository() {
        calls.push("forge.readRepository");
        return provider;
      },
      async readBranchRules() {
        calls.push("forge.readBranchRules");
        return rules;
      },
      async readTagRules() {
        calls.push("forge.readTagRules");
        return tags;
      },
      async readReleases() {
        calls.push("forge.readReleases");
        return releaseList;
      },
      async commitExists(probeRepository: string, sha: string) {
        calls.push(`forge.commitExists:${probeRepository}:${sha}`);
        return forgeCommit;
      },
      async commitTree(probeRepository: string, sha: string) {
        calls.push(`forge.commitTree:${probeRepository}:${sha}`);
        return forgeTree;
      },
    },
    ci: {
      readIdentity() {
        calls.push("ci.readIdentity");
        return ci;
      },
    },
    registry: {
      async probe(publishImage: boolean, options) {
        calls.push(`registry.probe:${options?.credentialFree === true}`);
        return publishImage ? registry : { ...registry, enabled: false, status: "disabled" };
      },
    },
    clock,
  };

  return {
    calls,
    ports,
    setConfig(value: string | null) {
      config = value;
    },
    setLegacyReview(value: boolean) {
      legacyReview = value;
    },
    setManifests(value: string[]) {
      manifests = value.map((path) => ({ path, content: validManifestContent(path) }));
    },
    setManifestFiles(value: ManifestFile[]) {
      manifests = value;
    },
    setWorkflows(value: typeof workflows) {
      workflows = value;
    },
    setLock(value: string | null) {
      lockText = value;
    },
    setGitSnapshot(value: typeof gitSnapshot) {
      gitSnapshot = value;
    },
    setBranchCommit(value: string | null) {
      branchCommit = value;
    },
    setAncestors(value: Set<string>) {
      ancestors = value;
    },
    setGitCommitExists(value: boolean) {
      gitCommitExists = value;
    },
    setForgeSupported(value: boolean) {
      forgeSupported = value;
    },
    setProvider(value: ProbeResult<unknown>) {
      provider = value;
    },
    setRules(value: ProbeResult<unknown>) {
      rules = value;
    },
    setTags(value: ProbeResult<unknown>) {
      tags = value;
    },
    setReleases(value: ProbeResult<unknown>) {
      releaseList = value;
    },
    setForgeCommit(value: ProbeResult<"exists" | "missing">) {
      forgeCommit = value;
    },
    setForgeTree(value: ProbeResult<string>) {
      forgeTree = value;
    },
    setCi(value: CiIdentityProbe) {
      ci = value;
    },
    setRegistry(value: RegistryProbe) {
      registry = value;
    },
  };
}

function codes(report: { blockers: readonly { code: string }[] }) {
  return report.blockers.map((blocker) => blocker.code);
}

void test("Given a ready consumer, When doctor runs, Then it reports every area without blockers", async () => {
  const fixture = createPorts();

  const report = await runDoctor(fixture.ports);

  assert.deepEqual(report, {
    schemaVersion: 1,
    command: "doctor",
    mode: "read-only",
    observedAt: "2026-12-30T12:00:00.000Z",
    ok: true,
    repository,
    provider: {
      kind: "source",
      status: "ok",
      capabilities: {
        repository: true,
        branchRules: true,
        tagRules: true,
        releases: true,
        commitLookup: true,
      },
      metadata: {
        id: "repo-id",
        owner: "acme",
        name: "widget",
        visibility: "public",
        objectFormat: "sha1",
        defaultBranch: "main",
        archived: false,
        viewerCanAdminister: true,
      },
    },
    releaseBranch: {
      name: "main",
      defaultBranch: "main",
      matchesDefault: true,
      exists: true,
    },
    protection: {
      branchRule: {
        pattern: "main",
        requirePull: true,
        requiredChecks: ["hidden:lint-gate/scan"],
        requireUpToDate: true,
        requireLinearHistory: true,
        requiredApprovals: 0,
        dismissStaleApprovals: true,
      },
      tagRule: { pattern: "v*" },
    },
    branchWriteScope: {
      proposalBranch: "release/next",
      allowed: true,
      evidence: "protected-ci",
    },
    ciIdentity: {
      kind: "source",
      detected: true,
      actor: "lhajoosten",
      repository,
      sourceRepository: repository,
      jobId: "fixture-job",
      ref: "refs/heads/main",
      sourceRef: "refs/heads/main",
      event: "push",
      sourceRevision: headCommit,
      contextRevision: headCommit,
      trust: "protected",
      protectedInvocation: true,
      credentialPresent: true,
      verified: true,
    },
    pin: {
      status: "reachable",
      repository: "lhajoosten/rolling-release",
      commitSha: pinCommit,
      workflowPath: ".source/workflows/rolling-release.ts",
      lockPresent: true,
      lockConsistent: true,
      reachable: true,
    },
    baseline: {
      status: "ok",
      kind: "stable-tag",
      reference: "v1.3.3",
      commitSha: tagCommit,
      reachable: true,
    },
    manifests: {
      status: "ok",
      files: ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"],
      directories: {},
    },
    registry: {
      enabled: false,
      status: "disabled",
      repository: null,
      credentialPresent: false,
    },
    legacyReview: { present: false, migrationRequired: false },
    blockers: [],
  });
  assert.equal(fixture.calls.includes("git.branchCommit"), true);
  assert.equal(
    fixture.calls.includes(`forge.commitExists:lhajoosten/rolling-release:${pinCommit}`),
    true,
  );
  assert.equal(fixture.calls.includes("registry.probe:true"), true);
});

void test("Given malformed release configuration, When doctor runs, Then CONFIG_INVALID is reported", async () => {
  const fixture = createPorts();
  fixture.setConfig('{"unknownSetting": true}');

  const report = await runDoctor(fixture.ports);

  assert.equal(report.ok, false);
  assert.deepEqual(codes(report), ["CONFIG_INVALID"]);
  assert.equal(report.blockers[0]?.area, "config");
});

void test("Given unsupported provider, When doctor runs, Then provider reads are skipped with PROVIDER_UNSUPPORTED", async () => {
  const fixture = createPorts();
  fixture.setForgeSupported(false);

  const report = await runDoctor(fixture.ports);

  assert.deepEqual(
    codes(report),
    [
      "BASELINE_UNREACHABLE",
      "BRANCH_WRITE_SCOPE_MISSING",
      "PIN_UNREACHABLE",
      "PROVIDER_UNSUPPORTED",
      "RELEASE_BRANCH_MISSING",
      "TAG_PROTECTION_MISSING",
      "MAIN_PROTECTION_MISSING",
    ].toSorted(),
  );
  assert.equal(
    fixture.calls.some((call) => call.startsWith("forge.")),
    false,
  );
  assert.equal(report.provider.status, "blocked");
  assert.deepEqual(report.provider.capabilities, {
    repository: false,
    branchRules: false,
    tagRules: false,
    releases: false,
    commitLookup: false,
  });
});

void test("Given provider read failures or invalid evidence, When doctor runs, Then typed blockers are exact", async () => {
  const scenarios: readonly [string, (fixture: ReturnType<typeof createPorts>) => void, string][] =
    [
      [
        "authentication",
        (f) => f.setProvider({ ok: false, reason: "unauthenticated" }),
        "PROVIDER_AUTH_MISSING",
      ],
      [
        "unreachable",
        (f) => f.setProvider({ ok: false, reason: "unavailable" }),
        "PROVIDER_UNREACHABLE",
      ],
      [
        "invalid metadata",
        (f) => f.setProvider({ ok: true, value: { owner: "acme" } }),
        "PROVIDER_READ_FAILED",
      ],
      [
        "repository mismatch",
        (f) =>
          f.setProvider({
            ok: true,
            value: { ...metadata, owner: "other", name: "widget" },
          }),
        "REPOSITORY_MISMATCH",
      ],
      [
        "archived repository",
        (f) => f.setProvider({ ok: true, value: { ...metadata, archived: true } }),
        "REPOSITORY_ARCHIVED",
      ],
      [
        "hosted sha256 unqualified",
        (f) => f.setProvider({ ok: true, value: { ...metadata, objectFormat: "sha256" } }),
        "PROVIDER_OBJECT_FORMAT_UNQUALIFIED",
      ],
      [
        "invalid branch rules",
        (f) => f.setRules({ ok: true, value: "not-an-array" }),
        "PROVIDER_READ_FAILED",
      ],
      [
        "missing tag rules",
        (f) => f.setTags({ ok: false, reason: "unavailable" }),
        "PROVIDER_UNREACHABLE",
      ],
      [
        "invalid releases response",
        (f) => f.setReleases({ ok: true, value: [{ tag: 1 }] }),
        "PROVIDER_READ_FAILED",
      ],
    ];
  for (const [label, mutate, expected] of scenarios) {
    const fixture = createPorts();
    mutate(fixture);
    const report = await runDoctor(fixture.ports);
    assert.equal(report.ok, false, label);
    assert.ok(codes(report).includes(expected), `${label}: ${codes(report).join(",")}`);
  }
});

void test("Given release branch and protection policy gaps, When doctor runs, Then each exact blocker is reported", async () => {
  const cases: readonly [string, (fixture: ReturnType<typeof createPorts>) => void, string[]][] = [
    [
      "branch is not default",
      (f) => f.setProvider({ ok: true, value: { ...metadata, defaultBranch: "trunk" } }),
      ["MAIN_PROTECTION_MISSING", "RELEASE_BRANCH_NOT_DEFAULT"],
    ],
    [
      "branch missing",
      (f) => {
        f.setProvider({ ok: true, value: { ...metadata, branches: ["trunk"] } });
        f.setBranchCommit(null);
      },
      ["BASELINE_UNREACHABLE", "BRANCH_WRITE_SCOPE_MISSING", "RELEASE_BRANCH_MISSING"],
    ],
    ["no main pull rule", (f) => f.setRules({ ok: true, value: [] }), ["MAIN_PROTECTION_MISSING"]],
    [
      "requirePull false",
      (f) =>
        f.setRules({
          ok: true,
          value: [
            {
              ...branchRule,
              requirePull: false,
              requireUpToDate: true,
              requireLinearHistory: true,
            },
          ],
        }),
      ["MAIN_PROTECTION_MISSING"],
    ],
    [
      "up to date missing",
      (f) => f.setRules({ ok: true, value: [{ ...branchRule, requireUpToDate: false }] }),
      ["MAIN_REQUIRE_UP_TO_DATE_MISSING"],
    ],
    [
      "linear history missing",
      (f) => f.setRules({ ok: true, value: [{ ...branchRule, requireLinearHistory: false }] }),
      ["MAIN_LINEAR_HISTORY_MISSING"],
    ],
    [
      "tag protection missing",
      (f) => f.setTags({ ok: true, value: [{ pattern: "release-*" }] }),
      ["TAG_PROTECTION_MISSING"],
    ],
    [
      "write scope uncorroborated",
      (f) => {
        f.setProvider({ ok: true, value: { ...metadata, branches: ["main"] } });
        f.setCi({ ...ciIdentity, actor: null });
      },
      ["BRANCH_WRITE_SCOPE_MISSING", "CI_IDENTITY_UNVERIFIED"],
    ],
  ];
  for (const [label, mutate, expected] of cases) {
    const fixture = createPorts();
    mutate(fixture);
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(codes(report), [...expected].toSorted(), label);
  }
});

void test("Given CI identity gaps, When doctor runs, Then only corroborated protected identities verify", async () => {
  const cases: readonly [string, Partial<CiIdentityProbe>, string][] = [
    [
      "local",
      {
        kind: "local",
        detected: false,
        actor: null,
        repository: null,
        sourceRepository: null,
        jobId: null,
        ref: null,
        sourceRef: null,
        event: null,
        sourceRevision: null,
        contextRevision: null,
        trust: "unknown",
        protectedInvocation: false,
        credentialPresent: false,
      },
      "CI_IDENTITY_MISSING",
    ],
    ["repository mismatch", { repository: "other/widget" }, "CI_IDENTITY_REPOSITORY_MISMATCH"],
    [
      "source repository mismatch",
      { sourceRepository: "other/widget" },
      "CI_IDENTITY_REPOSITORY_MISMATCH",
    ],
    ["missing job", { jobId: null }, "CI_IDENTITY_UNVERIFIED"],
    ["source ref mismatch", { sourceRef: "refs/heads/feature" }, "CI_IDENTITY_UNVERIFIED"],
    ["untrusted event", { event: "pull_request" }, "CI_IDENTITY_UNVERIFIED"],
    ["source revision mismatch", { sourceRevision: "d".repeat(40) }, "CI_IDENTITY_UNVERIFIED"],
    ["context revision mismatch", { contextRevision: "d".repeat(40) }, "CI_IDENTITY_UNVERIFIED"],
    ["unprotected invocation", { protectedInvocation: false }, "CI_IDENTITY_UNVERIFIED"],
    ["untrusted context", { trust: "trusted" }, "CI_IDENTITY_UNVERIFIED"],
    ["checkout ref mismatch", { ref: "refs/heads/feature" }, "CI_IDENTITY_UNVERIFIED"],
    ["credential missing", { credentialPresent: false }, "CI_IDENTITY_UNVERIFIED"],
  ];
  for (const [label, override, expected] of cases) {
    const fixture = createPorts();
    fixture.setCi({ ...ciIdentity, ...override });
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(
      codes(report).toSorted(),
      [expected, "BRANCH_WRITE_SCOPE_MISSING"].toSorted(),
      label,
    );
  }
});

void test("Given a fabricated CI revision that matches itself but differs from Git HEAD, When doctor runs, Then identity is unverified and write scope is not allowed", async () => {
  const fixture = createPorts();
  const fabricated = "d".repeat(40);
  fixture.setCi({ ...ciIdentity, sourceRevision: fabricated, contextRevision: fabricated });

  const report = await runDoctor(fixture.ports);

  assert.equal(report.ciIdentity.verified, false);
  assert.equal(report.branchWriteScope.allowed, false);
  assert.deepEqual(
    codes(report).toSorted(),
    ["BRANCH_WRITE_SCOPE_MISSING", "CI_IDENTITY_UNVERIFIED"].toSorted(),
  );
});

void test("Given pin graph variants, When doctor runs, Then active imports and provider outcomes are exact", async () => {
  const otherPin = "f".repeat(40);
  const cases: readonly [
    string,
    (fixture: ReturnType<typeof createPorts>) => void,
    readonly string[],
    boolean,
  ][] = [
    [
      "missing pin",
      (f) => {
        f.setWorkflows([]);
        f.setLock(null);
      },
      ["PIN_MISSING"],
      true,
    ],
    [
      "commented pin",
      (f) =>
        f.setWorkflows([
          {
            path: workflow.path,
            content: `// import { rollingRelease } from 'src:lhajoosten/rolling-release@${pinCommit}/.source/rolling-release.ts'\n`,
          },
        ]),
      ["PIN_MISSING"],
      true,
    ],
    ["missing lock", (f) => f.setLock(null), ["PIN_LOCK_MISMATCH"], true],
    [
      "mismatched lock commit",
      (f) =>
        f.setLock(
          JSON.stringify({
            version: 1,
            imports: {
              [`lhajoosten/rolling-release@${pinCommit}`]: {
                commit: otherPin,
                tree: "d".repeat(40),
                hash: "sha256:" + "e".repeat(64),
              },
            },
          }),
        ),
      ["PIN_LOCK_MISMATCH"],
      true,
    ],
    [
      "ambiguous provider imports",
      (f) =>
        f.setWorkflows([
          workflow,
          {
            path: ".source/workflows/other.ts",
            content:
              "import { x } from 'src:lhajoosten/rolling-release@" + otherPin + "/entry.ts'\n",
          },
        ]),
      ["PIN_AMBIGUOUS"],
      true,
    ],
    [
      "runtime revision mismatch",
      (f) =>
        f.setWorkflows([
          {
            path: workflow.path,
            content:
              "import { rollingRelease } from 'src:lhajoosten/rolling-release@" +
              pinCommit +
              "/.source/rolling-release.ts'\nexport default rollingRelease({ revision: '" +
              otherPin +
              "' })\n",
          },
        ]),
      ["PIN_RUNTIME_MISMATCH"],
      true,
    ],
    [
      "forge says pin missing",
      (f) => f.setForgeCommit({ ok: true, value: "missing" }),
      ["PIN_UNREACHABLE"],
      false,
    ],
    [
      "forge pin authorization missing",
      (f) => f.setForgeCommit({ ok: false, reason: "unauthenticated" }),
      ["PIN_AUTH_MISSING"],
      false,
    ],
    [
      "forge pin lookup fails",
      (f) => f.setForgeCommit({ ok: false, reason: "unavailable" }),
      ["PIN_UNAVAILABLE"],
      false,
    ],
    [
      "runtime revision mismatch in a project-first invocation",
      (f) =>
        f.setWorkflows([
          {
            path: workflow.path,
            content:
              "import { rollingRelease } from 'src:lhajoosten/rolling-release@" +
              pinCommit +
              "/.source/rolling-release.ts'\nexport default rollingRelease({ project: 'lint-gate', revision: '" +
              otherPin +
              "' })\n",
          },
        ]),
      ["PIN_RUNTIME_MISMATCH"],
      true,
    ],
    [
      "inline-commented import is not an active pin",
      (f) =>
        f.setWorkflows([
          {
            path: workflow.path,
            content: `const enabled = false; // import { rollingRelease } from 'src:lhajoosten/rolling-release@${pinCommit}/.source/rolling-release.ts'\n`,
          },
        ]),
      ["PIN_MISSING"],
      true,
    ],
    [
      "provider tree disagrees with the lock",
      (f) => f.setForgeTree({ ok: true, value: "e".repeat(40) }),
      ["PIN_LOCK_MISMATCH"],
      true,
    ],
    [
      "provider tree cannot be verified",
      (f) => f.setForgeTree({ ok: false, reason: "unavailable" }),
      ["PIN_UNAVAILABLE"],
      true,
    ],
  ];
  for (const [label, mutate, expected, reachable] of cases) {
    const fixture = createPorts();
    mutate(fixture);
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(codes(report), expected, label);
    assert.equal(report.pin.reachable, reachable, label);
  }
});

void test("Given baseline variants, When doctor runs, Then reviewed start SHA and highest reachable stable tag are selected", async () => {
  const older = "1".repeat(40);
  const highest = "2".repeat(40);
  const prerelease = "3".repeat(40);
  const unreachable = "4".repeat(40);

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [
        { name: "v1.9.0", commitSha: older },
        { name: "v1.10.0", commitSha: highest },
        { name: "v2.0.0-rc.1", commitSha: prerelease },
        { name: "not-a-version", commitSha: unreachable },
      ],
    });
    fixture.setAncestors(
      new Set([
        `${older}:${headCommit}`,
        `${highest}:${headCommit}`,
        `${prerelease}:${headCommit}`,
        `${older}:${highest}`,
      ]),
    );
    fixture.setReleases({ ok: true, value: [] });
    const report = await runDoctor(fixture.ports);
    assert.equal(fixture.calls.includes(`git.isAncestor:${highest}:${headCommit}`), true);
    assert.equal(
      report.baseline.status,
      "ok",
      JSON.stringify({ baseline: report.baseline, calls: fixture.calls }),
    );
    assert.deepEqual(report.baseline, {
      status: "ok",
      kind: "stable-tag",
      reference: "v1.10.0",
      commitSha: highest,
      reachable: true,
    });
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [],
    });
    fixture.setConfig(JSON.stringify({ publishImage: false, startSha: headCommit }));
    fixture.setAncestors(new Set([`${headCommit}:${headCommit}`]));
    fixture.setReleases({ ok: true, value: [] });
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(report.baseline, {
      status: "ok",
      kind: "start-sha",
      reference: headCommit,
      commitSha: headCommit,
      reachable: true,
    });
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [],
    });
    fixture.setReleases({ ok: true, value: [] });
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(codes(report), ["BASELINE_MISSING"]);
    assert.equal(report.baseline.status, "missing");
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [{ name: "v1.0.0", commitSha: unreachable }],
    });
    fixture.setAncestors(new Set());
    fixture.setReleases({ ok: true, value: [] });
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(codes(report), ["BASELINE_UNREACHABLE"]);
    assert.equal(report.baseline.reachable, false);
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [],
    });
    fixture.setConfig(JSON.stringify({ publishImage: false, startSha: pinCommit }));
    fixture.setAncestors(new Set());
    fixture.setReleases({ ok: true, value: [] });
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(codes(report), ["BASELINE_UNREACHABLE"]);
    assert.equal(report.baseline.kind, "start-sha");
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: false,
      reason: "not-repository",
      currentBranch: null,
      headSha: null,
      tags: [],
    });
    const report = await runDoctor(fixture.ports);
    assert.equal(report.ciIdentity.verified, false);
    assert.equal(report.branchWriteScope.allowed, false);
    assert.deepEqual(codes(report).toSorted(), [
      "BRANCH_WRITE_SCOPE_MISSING",
      "CI_IDENTITY_UNVERIFIED",
      "GIT_UNAVAILABLE",
    ]);
    assert.equal(report.baseline.status, "unavailable");
  }
});

void test("Given contradictory baseline evidence, When doctor runs, Then it fails closed", async () => {
  const other = "e".repeat(40);
  const older = "1".repeat(40);
  const highest = "2".repeat(40);

  {
    const fixture = createPorts();
    fixture.setReleases({
      ok: true,
      value: [{ tag: "v1.3.3", targetOid: other, draft: false, prerelease: false }],
    });

    const report = await runDoctor(fixture.ports);

    assert.ok(codes(report).includes("BASELINE_EVIDENCE_CONFLICT"));
    assert.equal(report.baseline.reference, "v1.3.3");
  }

  {
    const fixture = createPorts();
    fixture.setConfig(JSON.stringify({ publishImage: false, startSha: older }));
    fixture.setAncestors(new Set([`${tagCommit}:${headCommit}`, `${older}:${headCommit}`]));
    fixture.setReleases({ ok: true, value: [] });

    const report = await runDoctor(fixture.ports);

    assert.equal(report.baseline.kind, "stable-tag");
    assert.equal(report.baseline.reference, "v1.3.3");
    assert.equal(report.baseline.commitSha, tagCommit);
    assert.equal(report.baseline.reachable, true);
    assert.equal(
      codes(report).some((code) => code.startsWith("BASELINE_")),
      false,
    );
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [
        { name: "v2.0.0", commitSha: older },
        { name: "v1.0.0", commitSha: highest },
      ],
    });
    fixture.setAncestors(new Set([`${older}:${headCommit}`, `${highest}:${headCommit}`]));
    fixture.setReleases({ ok: true, value: [] });

    const report = await runDoctor(fixture.ports);

    assert.ok(codes(report).includes("BASELINE_AMBIGUOUS"));
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: "d".repeat(64),
      tags: [{ name: "v1.3.3", commitSha: tagCommit }],
    });
    fixture.setConfig(JSON.stringify({ publishImage: false, startSha: "d".repeat(64) }));
    fixture.setReleases({ ok: true, value: [] });

    const report = await runDoctor(fixture.ports);

    assert.ok(codes(report).includes("BASELINE_OBJECT_FORMAT_MISMATCH"));
  }
});

void test("Given published ordering, duplicate records and a local object format, When doctor runs, Then baseline evidence is exact", async () => {
  const firstTarget = "a".repeat(40);
  const secondTarget = "b".repeat(40);
  const v190 = "1".repeat(40);
  const v1100 = "2".repeat(40);

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [{ name: "v1.10.0", commitSha: v1100 }],
    });
    fixture.setAncestors(new Set([`${v1100}:${headCommit}`, `${v190}:${v1100}`]));
    fixture.setReleases({
      ok: true,
      value: [
        { tag: "v1.9.0", targetOid: v190, draft: false, prerelease: false },
        { tag: "v1.10.0", targetOid: v1100, draft: false, prerelease: false },
      ],
    });

    const report = await runDoctor(fixture.ports);

    assert.equal(report.baseline.reference, "v1.10.0");
    assert.equal(report.baseline.commitSha, v1100);
    assert.equal(codes(report).includes("BASELINE_EVIDENCE_CONFLICT"), false);
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: headCommit,
      tags: [{ name: "v1.10.0", commitSha: secondTarget }],
    });
    fixture.setAncestors(new Set([`${secondTarget}:${headCommit}`]));
    fixture.setReleases({
      ok: true,
      value: [
        { tag: "v1.10.0", targetOid: firstTarget, draft: false, prerelease: false },
        { tag: "v1.10.0", targetOid: secondTarget, draft: false, prerelease: false },
      ],
    });

    const report = await runDoctor(fixture.ports);

    assert.ok(codes(report).includes("BASELINE_EVIDENCE_CONFLICT"));
  }

  {
    const fixture = createPorts();
    fixture.setGitSnapshot({
      ok: true,
      reason: null,
      currentBranch: "main",
      headSha: "d".repeat(64),
      tags: [],
    });
    fixture.setConfig(JSON.stringify({ publishImage: false, startSha: "a".repeat(40) }));
    fixture.setAncestors(new Set([`${"a".repeat(40)}:${headCommit}`]));
    fixture.setReleases({ ok: true, value: [] });

    const report = await runDoctor(fixture.ports);

    assert.ok(codes(report).includes("BASELINE_OBJECT_FORMAT_MISMATCH"));
  }
});

void test("Given manifest, registry and legacy migration gaps, When doctor runs, Then blockers are exact", async () => {
  const cases: readonly [string, (fixture: ReturnType<typeof createPorts>) => void, string[]][] = [
    ["no manifests", (f) => f.setManifests([]), ["MANIFESTS_MISSING"]],
    ["lockfile without manifest", (f) => f.setManifests(["Cargo.lock"]), ["MANIFESTS_INVALID"]],
    [
      "malformed manifest content",
      (f) => f.setManifestFiles([{ path: "package.json", content: "{broken" }]),
      ["MANIFESTS_INVALID"],
    ],
    [
      "configured directory without manifest",
      (f) => {
        f.setConfig(
          JSON.stringify({
            publishImage: false,
            versionDirectories: { node: "frontend", python: "backend" },
          }),
        );
        f.setManifests(["frontend/package.json"]);
      },
      ["MANIFESTS_MISSING"],
    ],
    [
      "registry unconfigured",
      (f) => {
        f.setConfig('{"publishImage": true}');
        f.setRegistry({
          enabled: true,
          status: "unconfigured",
          repository: null,
          credentialPresent: false,
        });
      },
      ["REGISTRY_UNCONFIGURED"],
    ],
    [
      "registry credentials missing",
      (f) => {
        f.setConfig('{"publishImage": true}');
        f.setRegistry({
          enabled: true,
          status: "credentials-missing",
          repository: "https://registry.example/acme/widget",
          credentialPresent: false,
        });
      },
      ["REGISTRY_CREDENTIALS_MISSING"],
    ],
    [
      "registry unreachable",
      (f) => {
        f.setConfig('{"publishImage": true}');
        f.setRegistry({
          enabled: true,
          status: "unreachable",
          repository: "https://registry.example/acme/widget",
          credentialPresent: true,
        });
      },
      ["REGISTRY_UNREACHABLE"],
    ],
    [
      "registry unauthorized",
      (f) => {
        f.setConfig('{"publishImage": true}');
        f.setRegistry({
          enabled: true,
          status: "unauthorized",
          repository: "https://registry.example/acme/widget",
          credentialPresent: true,
        });
      },
      ["REGISTRY_UNAUTHORIZED"],
    ],
    [
      "registry invalid",
      (f) => {
        f.setConfig('{"publishImage": true}');
        f.setRegistry({
          enabled: true,
          status: "invalid",
          repository: null,
          credentialPresent: false,
        });
      },
      ["REGISTRY_CONFIG_INVALID"],
    ],
    ["legacy review migration", (f) => f.setLegacyReview(true), ["LEGACY_REVIEW_PRESENT"]],
  ];
  for (const [label, mutate, expected] of cases) {
    const fixture = createPorts();
    mutate(fixture);
    const report = await runDoctor(fixture.ports);
    assert.deepEqual(codes(report), expected, label);
  }
});

void test("Given configured version directories and complete manifests, When doctor runs, Then all ecosystems are accepted", async () => {
  const fixture = createPorts();
  fixture.setConfig(
    JSON.stringify({
      publishImage: false,
      versionDirectories: { node: "frontend", python: "backend", cargo: "engine" },
    }),
  );
  fixture.setManifests([
    "engine/Cargo.lock",
    "engine/Cargo.toml",
    "frontend/package.json",
    "frontend/pnpm-lock.yaml",
    "backend/pyproject.toml",
    "backend/uv.lock",
  ]);

  const report = await runDoctor(fixture.ports);

  assert.equal(report.ok, true);
  assert.equal(report.manifests.status, "ok");
  assert.deepEqual(report.manifests.directories, {
    node: "frontend",
    python: "backend",
    cargo: "engine",
  });
});

void test("Given identical evidence, When doctor is replayed, Then output is byte-identical and read-only", async () => {
  const fixture = createPorts();
  const first = await runDoctor(fixture.ports);
  const second = await runDoctor(fixture.ports);

  assert.deepEqual(first, second);
  assert.deepEqual([...new Set(fixture.calls)].toSorted(), [
    "ci.readIdentity",
    `forge.commitExists:lhajoosten/rolling-release:${pinCommit}`,
    `forge.commitTree:lhajoosten/rolling-release:${pinCommit}`,
    "forge.readBranchRules",
    "forge.readReleases",
    "forge.readRepository",
    "forge.readTagRules",
    "git.branchCommit",
    `git.isAncestor:${tagCommit}:${headCommit}`,
    "git.readSnapshot",
    "registry.probe:true",
    "workspace.hasLegacyReview",
    "workspace.readConfig",
    "workspace.readManifests",
    "workspace.readSourceEvidence",
  ]);
});

void test("Given malformed forge metadata shapes, When doctor runs, Then validation fails closed", async () => {
  const invalidShapes: unknown[] = [
    null,
    [],
    "text",
    { ...metadata, id: 1 },
    { ...metadata, defaultBranch: "" },
    { ...metadata, objectFormat: 1 },
    { ...metadata, archived: "no" },
    { ...metadata, viewerCanAdminister: "yes" },
    { ...metadata, branches: "main" },
  ];
  for (const shape of invalidShapes) {
    const fixture = createPorts();
    fixture.setProvider({ ok: true, value: shape });
    const report = await runDoctor(fixture.ports);
    assert.ok(codes(report).includes("PROVIDER_READ_FAILED"), JSON.stringify(shape));
  }
});
