import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createProposalPorts } from "./dist/src/cli/compose.js";
import { generatePrepared, prepareProposal } from "./dist/src/application/propose-release.js";
import { publishRelease } from "./dist/src/application/publish-release.js";
import { createSourcePublicationGitPort } from "./dist/src/adapters/source/publication.js";
import {
  makeImmutableProposal,
  releaseConfigDigest,
} from "./dist/src/domain/proposal/lifecycle.js";

const repository = "lhajoosten/rr-v2-qualification";
const repositoryId = 1519669908;
const botId = 356902848;
const ownerId = 168067651;
const previous = "4540d13b21c62b3a8c4033b47b46f930460181f2";
const firstTag = "f3e73c614adf1c7ac87fdca5eab7f81f7f3bf7cc";
const seedHead = "dfd678067638d423029a29c36393bfcbb1e0d070";
const branch = "rr-probe/v021-native";
const tag = "v0.2.1";
const date = "2027-01-01";
const root = "/work/canary";
const token = process.env.RR_CANARY_TOKEN;
const phase = process.argv[2];
assert.ok(token && ["draft", "publish"].includes(phase), "Missing scoped workflow authority");

const user = (account) => account?.id === ownerId && account.type === "User";
const hash = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
function git(args, options = {}) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    ...options,
  });
}
async function request(url, method = "GET", data, type = "application/json", absence = false) {
  const response = await fetch(url, {
    method,
    redirect: "error",
    headers: {
      authorization: "Bearer " + token,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "rolling-release-native-canary",
      "content-type": type,
    },
    body: data === undefined || Buffer.isBuffer(data) ? data : JSON.stringify(data),
    signal: AbortSignal.timeout(20000),
  });
  if (absence && response.status === 404) return null;
  assert.ok(
    response.ok,
    "GitHub API status " + response.status + " for " + method + " " + new URL(url).pathname,
  );
  return response.status === 204 ? null : response.json();
}
const api = (path, method, data, absence) =>
  request(
    "https://api.github.com/repos/" + repository + path,
    method,
    data,
    "application/json",
    absence,
  );
const ref = (path) => api("/git/ref/" + path, "GET", undefined, true);
const commit = (oid) => api("/git/commits/" + oid);
const currentMain = async () => (await ref("heads/main"))?.object.sha;
const pull = (number) => api("/pulls/" + number);

async function scope() {
  const installation = await request("https://api.github.com/installation/repositories?per_page=2");
  assert.equal(installation.total_count, 1);
  assert.deepEqual(
    installation.repositories.map(({ id, full_name }) => [id, full_name]),
    [[repositoryId, repository]],
  );
  const repo = await api("");
  assert.ok(
    repo.id === repositoryId && !repo.private && !repo.archived && repo.default_branch === "main",
  );
  assert.equal((await api("/branches/main")).protected, true);
  // The canary App can verify the sealed baseline without reading admin settings.
  // observeRelease independently checks immutability on the new published release.
  const baseline = await api("/releases/tags/v0.2.0");
  assert.ok(
    baseline.id === 506494316 &&
      baseline.tag_name === "v0.2.0" &&
      baseline.immutable === true &&
      !baseline.draft &&
      !baseline.prerelease,
    "Previously verified immutable baseline release changed",
  );
  await verifyProtection();
}

async function verifyProtection() {
  // These exact ruleset revisions were checked with an empty bypass list. GitHub
  // omits that list for the scoped App, but still exposes the revision timestamp.
  const policies = [
    [31005163, "tag", "2026-12-31T23:11:10.921Z", "refs/tags/v*"],
    [31006423, "branch", "2027-01-01T13:38:14.289Z", "refs/heads/" + branch],
  ];
  for (const [id, target, revision, include] of policies) {
    const rule = await api("/rulesets/" + id);
    assert.ok(
      rule.id === id &&
        rule.target === target &&
        rule.source === repository &&
        rule.enforcement === "active" &&
        Date.parse(rule.updated_at) === Date.parse(revision) &&
        (rule.bypass_actors === undefined || rule.bypass_actors.length === 0),
      "Verified no-bypass canary ruleset revision changed",
    );
    assert.ok(rule.conditions.ref_name.include.includes(include));
    assert.deepEqual(rule.conditions.ref_name.exclude, []);
    assert.ok(
      ["update", "deletion"].every((type) => rule.rules.some((item) => item.type === type)),
    );
  }
}

async function evidence() {
  const seed = await pull(6);
  assert.ok(
    seed.merged &&
      user(seed.merged_by) &&
      seed.head.sha === seedHead &&
      seed.head.repo.id === repositoryId &&
      seed.base.repo.id === repositoryId &&
      seed.base.ref === "main",
  );
  const source = seed.merge_commit_sha;
  const [original, landed] = await Promise.all([commit(seedHead), commit(source)]);
  assert.deepEqual(
    original.parents.map(({ sha }) => sha),
    [previous],
  );
  assert.deepEqual(
    landed.parents.map(({ sha }) => sha),
    [previous],
  );
  assert.equal(original.tree.sha, landed.tree.sha);
  assert.equal(original.message.trimEnd(), "fix(fixture): correct the sample total");
  const [a, b] = await Promise.all([ref("tags/v0.1.0"), ref("tags/v0.2.0")]);
  assert.equal(a.object.sha, firstTag);
  assert.equal(b.object.sha, previous);
  git(["checkout", "-q", "-B", "main", source]);
  const file = "/work/evidence.json";
  writeFileSync(
    file,
    JSON.stringify({
      schema: 1,
      repository,
      provider: "github",
      releaseBranch: "main",
      date,
      source,
      producer: source,
      publishedReleases: [
        { tag: "v0.1.0", targetOid: firstTag, draft: false, prerelease: false },
        { tag: "v0.2.0", targetOid: previous, draft: false, prerelease: false },
      ],
      pullRequests: [
        {
          number: 6,
          state: "merged",
          commitCount: 1,
          base: { repository, ref: "main", sha: previous },
          head: { repository, ref: seed.head.ref, sha: seedHead, tree: original.tree.sha },
          landingKind: "squash",
          landings: [source],
          originalCommits: [
            {
              sha: seedHead,
              subject: original.message.trimEnd(),
              author: "lhajoosten",
              gitAuthor: { name: original.author.name, email: original.author.email },
              parents: [previous],
              tree: original.tree.sha,
              corroboration: { kind: "local-git" },
            },
          ],
          requiredAction: null,
        },
      ],
    }),
  );
  return { file, source };
}

async function proposal(source, file) {
  const ports = createProposalPorts(root, repository, file, {
    ...process.env,
    ROLLING_RELEASE_PROVIDER: "github",
  });
  const prepared = await prepareProposal(ports);
  if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
  const result = await generatePrepared(ports, prepared, "/work/proposal");
  if (result.status !== "proposed") throw new Error(JSON.stringify(result));
  const record = makeImmutableProposal(
    result.manifest,
    prepared.plan,
    releaseConfigDigest(prepared.config),
  );
  assert.equal("v" + record.version, tag);
  assert.equal(record.source, source);
  assert.equal(result.manifest.publishImage, false);
  assert.deepEqual(record.files.map(({ path }) => path).toSorted(), [
    ".rolling-release/review.json",
    "CHANGELOG.md",
    "pyproject.toml",
  ]);
  return { record, text: result.pullRequestBody.trimEnd() };
}

function stageCommit(record) {
  git(["read-tree", record.source]);
  for (const { path } of record.files) {
    const blob = git(["hash-object", "-w", "--no-filters", "/work/proposal/" + path]).trim();
    git(["update-index", "--add", "--cacheinfo", "100644," + blob + "," + path]);
  }
  assert.equal(git(["write-tree"]).trim(), record.tree);
  const identity = {
    GIT_AUTHOR_NAME: "Rolling Release",
    GIT_COMMITTER_NAME: "Rolling Release",
    GIT_AUTHOR_EMAIL: "rolling-release@example.invalid",
    GIT_COMMITTER_EMAIL: "rolling-release@example.invalid",
    GIT_AUTHOR_DATE: date + "T00:00:00Z",
    GIT_COMMITTER_DATE: date + "T00:00:00Z",
  };
  assert.equal(
    git(["commit-tree", record.tree, "-p", record.source], {
      input: record.title + "\n",
      env: { ...process.env, ...identity },
    }).trim(),
    record.head,
  );
}

async function findPull() {
  const query = new URLSearchParams({
    state: "all",
    head: "lhajoosten:" + branch,
    base: "main",
    per_page: "2",
  });
  const matches = await api("/pulls?" + query);
  assert.ok(matches.length <= 1, "Ambiguous proposal history");
  return matches.length ? pull(matches[0].number) : null;
}

function verifyPull(pr, record, text) {
  assert.ok(
    pr &&
      pr.user.id === botId &&
      pr.user.login === "rolling-release-log[bot]" &&
      pr.title === record.title &&
      pr.body === text &&
      pr.head.ref === branch &&
      pr.head.sha === record.head &&
      pr.head.repo.id === repositoryId &&
      pr.base.ref === "main" &&
      pr.base.sha === record.source &&
      pr.base.repo.id === repositoryId &&
      pr.auto_merge === null,
    "PR does not match the RC6 generated proposal",
  );
}

async function draft(record, text) {
  assert.equal(await currentMain(), record.source);
  const existing = await ref("heads/" + branch);
  if (existing === null) {
    stageCommit(record);
    const auth = Buffer.from("x-access-token:" + token).toString("base64");
    git(["push", "--no-follow-tags", "origin", record.head + ":refs/heads/" + branch], {
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.https://github.com/.extraHeader",
        GIT_CONFIG_VALUE_0: "Authorization: Basic " + auth,
      },
    });
  }
  assert.equal((await ref("heads/" + branch)).object.sha, record.head);
  const pr = await findPull();
  if (pr === null) {
    assert.equal(await currentMain(), record.source);
    await api("/pulls", "POST", {
      head: branch,
      base: "main",
      title: record.title,
      body: text,
      draft: true,
    });
  }
  const found = await findPull();
  verifyPull(found, record, text);
  assert.ok(found.state === "open" && found.draft);
  console.log("RR draft", pr === null ? "created" : "existing", found.html_url, record.head);
}

async function publish(record, text) {
  const pr = await findPull();
  verifyPull(pr, record, text);
  assert.ok(
    pr.state === "closed" && pr.merged && user(pr.merged_by),
    "Independent human merge missing",
  );
  const sha = pr.merge_commit_sha;
  const proof = await commit(sha);
  assert.equal(
    proof.message.trimEnd(),
    record.title,
    "Squash title and empty body must match the proposal",
  );
  const gitPort = createSourcePublicationGitPort(root, repository);
  const actual = await gitPort.readCommit(sha);
  assert.ok(actual && /^[a-f0-9]{40}$/.test(sha));
  async function approved() {
    const reviews = await api("/pulls/" + pr.number + "/reviews?per_page=100");
    assert.ok(reviews.length < 100);
    const last = reviews
      .filter(
        (review) =>
          user(review.user) &&
          ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state),
      )
      .at(-1);
    return last?.state === "APPROVED" && last.commit_id === record.head;
  }
  assert.ok(await approved(), "Owner approval on the exact proposal head is required");
  const landing = {
    repository,
    base: "main",
    sha,
    head: record.head,
    tree: proof.tree.sha,
    parents: proof.parents.map(({ sha: parent }) => parent),
    subject: record.title,
    body: null,
    mergeMethod: "squash",
    previousMain: record.source,
    merger: pr.merged_by.login,
    author: pr.merged_by.login,
    gitAuthor: { name: actual.authorName, email: actual.authorEmail },
    humanMerge: true,
    requiredChecks: [],
    checks: [],
    requiredApprovals: 1,
    approvals: [{ actor: pr.merged_by.login, sha: record.head }],
    dismissedApprovals: false,
  };
  async function authority() {
    await verifyProtection();
    const live = await pull(pr.number);
    return (
      (await currentMain()) === sha &&
      live.merged &&
      live.merge_commit_sha === sha &&
      live.head.sha === record.head &&
      user(live.merged_by) &&
      (await approved())
    );
  }
  const assets = Object.fromEntries([
    ["CHANGELOG.md", readFileSync("/work/proposal/CHANGELOG.md")],
    ["review.json", readFileSync("/work/proposal/.rolling-release/review.json")],
  ]);
  const expectedNotes = record.body;
  async function releaseRecord() {
    const releases = await api("/releases?per_page=100");
    assert.ok(releases.length < 100);
    const matches = releases.filter((release) => release.tag_name === tag);
    assert.ok(matches.length <= 1);
    const value = matches[0];
    if (value)
      assert.ok(
        value.name === tag && value.body === expectedNotes && !value.prerelease,
        "Existing release differs from the frozen RR notes",
      );
    return value;
  }
  function assetMatches(release) {
    assert.ok(release.assets.length === Object.keys(assets).length);
    for (const [name, bytes] of Object.entries(assets)) {
      const match = release.assets.filter((asset) => asset.name === name);
      assert.ok(
        match.length === 1 && match[0].digest === hash(bytes),
        "Release asset digest mismatch",
      );
    }
  }
  async function observeTag() {
    const found = await ref("tags/" + tag);
    if (!found) return { state: "absent" };
    assert.ok(found.ref === "refs/tags/" + tag && found.object.type === "commit");
    return {
      state: "present",
      value: {
        repository,
        tag,
        objectSha: found.object.sha,
        commitSha: found.object.sha,
        peeled: true,
      },
    };
  }
  async function observeRelease() {
    const release = await releaseRecord();
    if (!release || release.draft) return { state: "absent" };
    assert.ok(release.immutable === true && (await api("/releases/latest")).tag_name !== tag);
    assert.equal((await observeTag()).value?.commitSha, sha);
    assetMatches(release);
    return {
      state: "present",
      value: {
        id: String(release.id),
        repository,
        tag,
        name: release.name,
        body: release.body,
        targetOid: sha,
        draft: release.draft,
        prerelease: release.prerelease,
        latest: false,
      },
    };
  }
  const publication = {
    capabilities: {
      createTag: true,
      publishRelease: true,
      immutableTags: true,
      consistentReads: true,
      humanMerge: true,
    },
    observeTag,
    observeRelease,
    async createTag({ repository: target, tag: version, targetOid }) {
      assert.deepEqual([target, version, targetOid], [repository, tag, sha]);
      const result = await api("/git/refs", "POST", { ref: "refs/tags/" + tag, sha });
      assert.equal(result.object.sha, sha);
      return { status: "created", value: (await observeTag()).value };
    },
    async publishRelease(input) {
      assert.deepEqual(
        [input.repository, input.tag, input.name, input.body, input.targetOid],
        [repository, tag, tag, expectedNotes, sha],
      );
      let release = await releaseRecord();
      if (!release) {
        release = await api("/releases", "POST", {
          tag_name: tag,
          target_commitish: sha,
          name: tag,
          body: expectedNotes,
          draft: true,
          prerelease: false,
          make_latest: "false",
        });
      }
      assert.ok(release.draft && Number.isSafeInteger(release.id));
      for (const [name, bytes] of Object.entries(assets)) {
        const current = release.assets.find((asset) => asset.name === name);
        const uploaded =
          current ??
          (await request(
            "https://uploads.github.com/repos/" +
              repository +
              "/releases/" +
              release.id +
              "/assets?name=" +
              encodeURIComponent(name),
            "POST",
            bytes,
            "application/octet-stream",
          ));
        assert.equal(uploaded.digest, hash(bytes));
      }
      assert.ok(await authority(), "Protected landing changed during evidence upload");
      await api("/releases/" + release.id, "PATCH", { draft: false, make_latest: "false" });
      return { status: "created", value: (await observeRelease()).value };
    },
  };
  const result = await publishRelease(
    { proposal: record, landing },
    record,
    { git: gitPort, publication },
    authority,
  );
  if (result.status !== "published") throw new Error(JSON.stringify(result));
  console.log(
    "RR publication",
    result.action,
    "tag",
    result.tag.tag,
    "target",
    result.tag.commitSha,
    "release",
    result.release.id,
    "assets",
    Object.keys(assets).join(","),
  );
}

await scope();
const { file, source } = await evidence();
const { record, text } = await proposal(source, file);
await (phase === "draft" ? draft(record, text) : publish(record, text));
