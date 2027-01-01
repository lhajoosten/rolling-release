import { createProposalPort } from "./dist/src/adapters/proposal.js";
import { selectReleaseFiles } from "./dist/src/domain/release/files.js";
import assert from "node:assert/strict";
import {
  currentHeadReviewDecision,
  normalizeNativeSquashMessage,
} from "./rr-v2-canary-dispatch.ts";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createProposalPorts } from "./dist/src/cli/compose.js";
import { generatePrepared, prepareProposal } from "./dist/src/application/propose-release.js";
import { publishRelease } from "./dist/src/application/publish-release.js";
import { createSourcePublicationGitPort } from "./dist/src/adapters/source/publication.js";
import {
  makeImmutableProposal,
  releaseConfigDigest,
} from "./dist/src/domain/proposal/lifecycle.js";

const repository = "lhajoosten/rr-qualification-cae28736";
const repositoryId = 1520954259;
const botId = 356902848;
const botLogin = "rolling-release-log[bot]";
const botEmail = "356902848+rolling-release-log[bot]@users.noreply.github.com";
const ownerId = 168067651;
const baselineSha = "534622008544625199dc0dca359fa76c0eeec017";
const seedPr = Number(process.env.RR_CANARY_SEED_PR);
const seedHead = process.env.RR_CANARY_SEED_HEAD_SHA ?? "";
const seedBase = process.env.RR_CANARY_SEED_BASE_SHA ?? "";
const seedSubject = process.env.RR_CANARY_SEED_SUBJECT ?? "";
const branch = process.env.RR_CANARY_BRANCH ?? "";
const tag = process.env.RR_CANARY_TAG ?? "";
const date = process.env.RR_CANARY_DATE ?? "";
const branchRulesetRevision = process.env.RR_CANARY_BRANCH_RULESET_REVISION ?? "";
const candidatePr = process.env.RR_CANARY_CANDIDATE_PR
  ? Number(process.env.RR_CANARY_CANDIDATE_PR)
  : null;
const candidateHeadSha = process.env.RR_CANARY_CANDIDATE_HEAD_SHA ?? null;
const root = "/work/canary";
const token = process.env.RR_CANARY_TOKEN;
const phase = process.argv[2];
assert.ok(token && ["draft", "publish"].includes(phase), "Missing scoped workflow authority");
assert.ok(
  Number.isSafeInteger(seedPr) && seedPr === 1,
  "A fresh reviewed canary seed PR is required",
);
assert.match(seedHead, /^[a-f0-9]{40}$/u);
assert.match(seedBase, /^[a-f0-9]{40}$/u);
assert.match(seedSubject, /^(feat|fix|perf|docs|refactor|test|chore)\([a-z0-9-]+\): .+$/u);
assert.match(branch, /^rr-probe\/v[0-9]+\.[0-9]+\.[0-9]+-native$/u);
assert.match(tag, /^v[0-9]+\.[0-9]+\.[0-9]+$/u);
assert.notEqual(tag, "v0.2.1", "The historical untagged v0.2.1 landing cannot be reused");
assert.equal(branch, "rr-probe/" + tag + "-native");
assert.match(date, /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u);
assert.ok(Number.isFinite(Date.parse(branchRulesetRevision)));
if (phase === "publish") {
  assert.ok(Number.isSafeInteger(candidatePr) && candidatePr > seedPr);
  assert.match(candidateHeadSha ?? "", /^[a-f0-9]{40}$/u);
}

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
  if (phase === "publish") assert.equal(method, "GET", "Sealed release replay is read-only");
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
  const baseline = await api("/releases/tags/v0.2.1");
  assert.ok(
    baseline.id === 506862901 &&
      baseline.tag_name === "v0.2.1" &&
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
    [31054778, "tag", "2027-01-01T21:15:11.245+01:00", "refs/tags/v*"],
    [31054779, "branch", branchRulesetRevision, "refs/heads/" + branch],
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
  const mainRule = await api("/rulesets/31054777");
  const mainConditions = mainRule.conditions.ref_name;
  const mainRules = mainRule.rules;
  const pullRequestRule = mainRules.find((item) => item.type === "pull_request");
  assert.ok(
    mainRule.id === 31054777 &&
      mainRule.source === repository &&
      mainRule.target === "branch" &&
      mainRule.enforcement === "active" &&
      Date.parse(mainRule.updated_at) === Date.parse("2027-01-01T21:15:10.418+01:00") &&
      mainConditions.include.includes("refs/heads/main") &&
      mainConditions.exclude.length === 0 &&
      (mainRule.bypass_actors === undefined || mainRule.bypass_actors.length === 0) &&
      pullRequestRule?.parameters.required_review_thread_resolution === true &&
      Number.isSafeInteger(pullRequestRule?.parameters.required_approving_review_count) &&
      pullRequestRule.parameters.required_approving_review_count >= 0 &&
      ["deletion", "non_fast_forward", "required_linear_history"].every((type) =>
        mainRules.some((item) => item.type === type),
      ),
    "Verified exact no-bypass canary main review policy changed",
  );
  return pullRequestRule.parameters.required_approving_review_count;
}

async function evidence() {
  const seed = await pull(seedPr);
  assert.ok(
    seed.merged &&
      user(seed.merged_by) &&
      seed.head.sha === seedHead &&
      seed.head.repo.id === repositoryId &&
      seed.base.repo.id === repositoryId &&
      seed.base.ref === "main" &&
      seed.base.sha === seedBase &&
      seed.title === seedSubject,
  );
  const source = seed.merge_commit_sha;
  const [original, landed, originalAttribution] = await Promise.all([
    commit(seedHead),
    commit(source),
    api("/commits/" + seedHead),
  ]);
  assert.equal(originalAttribution.author?.id, ownerId);
  assert.equal(originalAttribution.author?.login, "lhajoosten");
  assert.deepEqual(
    original.parents.map(({ sha }) => sha),
    [seedBase],
  );
  assert.deepEqual(
    landed.parents.map(({ sha }) => sha),
    [seedBase],
  );
  assert.equal(original.tree.sha, landed.tree.sha);
  assert.equal(original.message.trimEnd(), seedSubject);
  const b = await ref("tags/v0.2.1");
  assert.equal(b.object.sha, baselineSha);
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
        { tag: "v0.2.1", targetOid: baselineSha, draft: false, prerelease: false },
      ],
      pullRequests: [
        {
          number: seedPr,
          state: "merged",
          commitCount: 1,
          base: { repository, ref: "main", sha: seedBase },
          head: { repository, ref: seed.head.ref, sha: seedHead, tree: original.tree.sha },
          landingKind: "squash",
          landings: [source],
          originalCommits: [
            {
              sha: seedHead,
              subject: original.message.trimEnd(),
              author: "lhajoosten",
              gitAuthor: { name: original.author.name, email: original.author.email },
              parents: [seedBase],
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
  const environment = { ...process.env, ROLLING_RELEASE_PROVIDER: "github" };
  const ports = {
    ...createProposalPorts(root, repository, file, environment),
    proposal: createProposalPort(root, {
      environment,
      commitIdentity: { name: botLogin, email: botEmail },
    }),
  };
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
    GIT_AUTHOR_NAME: botLogin,
    GIT_COMMITTER_NAME: botLogin,
    GIT_AUTHOR_EMAIL: botEmail,
    GIT_COMMITTER_EMAIL: botEmail,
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
  const requiredApprovals = await verifyProtection();
  const pr = await findPull();
  verifyPull(pr, record, text);
  assert.equal(pr.number, candidatePr, "The exact reviewed canary proposal PR changed");
  assert.equal(pr.head.sha, candidateHeadSha, "The exact reviewed canary proposal head changed");
  assert.ok(
    pr.state === "closed" && pr.merged && user(pr.merged_by),
    "Independent human merge missing",
  );
  const sha = pr.merge_commit_sha;
  const proof = await commit(sha);
  const attribution = await api("/commits/" + sha);
  assert.equal(
    attribution.author?.id,
    botId,
    "Squash author must resolve to the installed GitHub App",
  );
  assert.equal(
    attribution.author?.login,
    botLogin,
    "Squash author must be the installed GitHub App",
  );
  assert.equal(attribution.author?.type, "Bot", "Squash author must be a native GitHub bot");
  assert.equal(pr.user?.id, botId, "Proposal PR author must resolve to the installed GitHub App");
  assert.equal(pr.user?.login, botLogin, "Proposal PR author must be the installed GitHub App");
  assert.equal(pr.user?.type, "Bot", "Proposal PR author must be a native GitHub bot");
  assert.equal(
    attribution.commit.author.name,
    botLogin,
    "Squash author name must match the installed GitHub App",
  );
  assert.equal(
    attribution.commit.author.email,
    botEmail,
    "Squash author must use the native App noreply",
  );
  assert.equal(
    normalizeNativeSquashMessage(proof.message, record.title, pr.number),
    record.title,
    "Squash message must match the exact GitHub App format",
  );
  const nativeGit = createSourcePublicationGitPort(root, repository);
  const gitPort = {
    ...nativeGit,
    async readCommit(oid) {
      const localCommit = await nativeGit.readCommit(oid);
      if (oid !== sha || !localCommit) return localCommit;
      const raw = git(["show", "-s", "--format=format:%B", oid]);
      assert.equal(raw.replace(/\n$/u, ""), proof.message.replace(/\n$/u, ""));
      assert.equal(localCommit.subject, raw.split("\n")[0]);
      const subject = normalizeNativeSquashMessage(raw, record.title, pr.number);
      return { ...localCommit, subject };
    },
  };
  const actual = await gitPort.readCommit(sha);
  assert.ok(actual && /^[a-f0-9]{40}$/.test(sha));
  assert.equal(actual.authorEmail, botEmail, "Git landing must retain the native App author email");
  async function reviewDecision() {
    const reviews = await api("/pulls/" + pr.number + "/reviews?per_page=100");
    assert.ok(reviews.length < 100);
    const decision = currentHeadReviewDecision(reviews, record.head);
    assert.equal(
      decision.hasCurrentHeadChangesRequested,
      false,
      "An unresolved current-head CHANGES_REQUESTED review blocks publication",
    );
    assert.ok(
      decision.approvers.length >= requiredApprovals,
      "Required current-head approvals are missing",
    );
    return decision;
  }
  const review = await reviewDecision();
  const approvalEvidence = review.approvers
    .slice(0, requiredApprovals)
    .map((actor) => ({ actor, sha: record.head }));
  const landing = {
    provider: "github",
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
    author: attribution.author.login,
    gitAuthor: { name: actual.authorName, email: actual.authorEmail },
    humanMerge: true,
    requiredChecks: [],
    checks: [],
    requiredApprovals,
    approvals: approvalEvidence,
    dismissedApprovals: false,
    github: {
      pullRequestNumber: pr.number,
      squashMessage: proof.message,
      pullRequestAuthor: {
        id: pr.user.id,
        login: pr.user.login,
        type: pr.user.type,
      },
      commitAuthor: {
        id: attribution.author.id,
        login: attribution.author.login,
        type: attribution.author.type,
        name: attribution.commit.author.name,
        email: attribution.commit.author.email,
      },
      hasCurrentHeadChangesRequested: review.hasCurrentHeadChangesRequested,
    },
  };
  async function authority() {
    const live = await pull(pr.number);
    const policy = await verifyProtection();
    const reviews = await reviewDecision();
    return (
      (await currentMain()) === sha &&
      live.merged &&
      live.merge_commit_sha === sha &&
      live.head.sha === record.head &&
      live.user?.id === botId &&
      live.user?.login === botLogin &&
      live.user?.type === "Bot" &&
      user(live.merged_by) &&
      policy === requiredApprovals &&
      !reviews.hasCurrentHeadChangesRequested &&
      reviews.approvers.length >= requiredApprovals
    );
  }
  const reviewBytes = readFileSync("/work/proposal/.rolling-release/review.json");
  const changelog = readFileSync("/work/proposal/CHANGELOG.md");
  for (const [path, bytes] of [
    [".rolling-release/review.json", reviewBytes],
    ["CHANGELOG.md", changelog],
  ]) {
    assert.equal(hash(bytes), "sha256:" + record.files.find((f) => f.path === path).outputSha256);
    assert.deepEqual(git(["show", sha + ":" + path], { encoding: "buffer" }), bytes);
  }
  const { downloads, evidence: evidenceFiles } = selectReleaseFiles([
    { name: "CHANGELOG.md", purpose: "notes", content: changelog },
    { name: "review.json", purpose: "evidence", content: reviewBytes },
  ]);
  assert.equal(downloads.size, 0);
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
    assert.equal(release.assets.length, downloads.size);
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
      assert.equal(release.assets.length, downloads.size);
      assert.ok(await authority(), "Protected landing changed before publication");
      await api("/releases/" + release.id, "PATCH", { draft: false, make_latest: "false" });
      return { status: "created", value: (await observeRelease()).value };
    },
  };
  // The sealed qualification release must remain independently verifiable without CI artifacts.
  const sealed = await releaseRecord();
  assert.ok(
    sealed?.id === 506875650 && sealed.author.id === botId && sealed.target_commitish === sha,
  );
  assert.equal((await observeRelease()).state, "present");
  const result = await publishRelease(
    { proposal: record, landing, expectedReleaseId: String(sealed.id) },
    record,
    { git: gitPort, publication },
    authority,
  );
  if (result.status !== "published") throw new Error(JSON.stringify(result));
  const receipt = Buffer.from(
    JSON.stringify({
      repository,
      tag,
      target: sha,
      pr: pr.number,
      head: record.head,
      tree: record.tree,
      planDigest: record.planDigest,
      proposal: record.id,
      releaseId: result.release.id,
      reviewSha256: hash(reviewBytes),
      changelogSha256: hash(changelog),
    }) + "\n",
  );
  const output = "/work/rr-evidence";
  mkdirSync(output);
  writeFileSync(output + "/review.json", evidenceFiles.get("review.json"), { flag: "wx" });
  writeFileSync(output + "/release-receipt.json", receipt, { flag: "wx" });
  console.log(
    "RR publication",
    result.action,
    tag,
    sha,
    "release",
    result.release.id,
    "receipt",
    hash(receipt),
  );
}

await scope();
const { file, source } = await evidence();
const { record, text } = await proposal(source, file);
await (phase === "draft" ? draft(record, text) : publish(record, text));
