import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { parseUniqueJson } from "../../domain/config/unique-json.ts";
import { gitObjectFormat, isFullGitObjectId } from "../../domain/git/object-id.ts";
import { parseGitCommitObject } from "../../domain/git/commit-object.ts";
import { parseReleasePlanEvidence } from "../../domain/release-plan/evidence.ts";
import type { NativePullRequestEvidence } from "../../domain/release-plan/model.ts";
import type { ForgeCommit } from "../../domain/forge/model.ts";
import type { SourceForgePort } from "../../ports/forge.ts";
import { runGit } from "../git.ts";
import { sameCommit } from "../forge-reader.ts";
import { createReleaseGitPort } from "../release-git.ts";

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Originals do not match the reviewed Source revision");
}

async function rawCommit(root: string, commit: ForgeCommit) {
  const format = gitObjectFormat(commit.sha);
  const result = await runGit(root, ["cat-file", "commit", commit.sha], { requireUtf8: true });
  check(format && result.ok);
  const bytes = Buffer.from(result.stdout);
  check(
    bytes.length <= 1048576 &&
      createHash(format)
        .update("commit " + String(bytes.length) + "\0")
        .update(bytes)
        .digest("hex") === commit.sha,
  );
  const parsed = parseGitCommitObject(result.stdout);
  check(
    parsed && sameCommit(commit, { ...parsed, sha: commit.sha, repository: commit.repository }),
  );
  return bytes.toString("hex");
}

function checkCaptureIdentity(number: number, base: string, head: string) {
  check(
    Number.isSafeInteger(number) &&
      number > 0 &&
      isFullGitObjectId(base) &&
      isFullGitObjectId(head) &&
      head.length === base.length,
  );
}

/** Read at both ends of the capture. Never trust a branch name as the review identity. */
export async function captureOriginals(input: {
  readonly root: string;
  readonly forge: SourceForgePort;
  readonly repository: string;
  readonly number: number;
  readonly base: string;
  readonly head: string;
  readonly now: () => Date;
}) {
  const { root, forge, repository, number, base, head, now } = input;
  checkCaptureIdentity(number, base, head);
  const git = createReleaseGitPort(root);
  check((await git.readOriginRepository("source")) === repository);
  async function inspect() {
    const current = await forge.readPullRequest(repository, number);
    check(current.ok);
    const p = current.value;
    check(
      p.state === "open" &&
        p.number === number &&
        p.base.repository === repository &&
        p.base.sha === base &&
        p.head.repository === repository &&
        p.head.sha === head &&
        p.head.tree &&
        p.author,
    );
    const snapshot = await git.readSnapshot();
    check(snapshot.ok && snapshot.headSha === head);
    return {
      number,
      repository,
      base,
      head,
      tree: p.head.tree,
      author: p.author,
      ref: p.head.name,
      baseRef: p.base.name,
    };
  }
  const observed = await inspect();
  const range = await git.readCommitRange(base, head);
  check(range && range.length > 0 && range.length <= 1000 && (await git.isAncestor(base, head)));
  const records = await forge.readPullRequestCommits(repository, number, head);
  check(records.ok && records.value.length === range.length);
  const bySha = new Map(records.value.map((c) => [c.sha, c]));
  const objects: Record<string, string> = {};
  let total = 0;
  for (const sha of range) {
    const c = bySha.get(sha);
    check(c && c.repository === repository && (sha !== head || c.tree === observed.tree));
    const raw = await rawCommit(root, c);
    total += raw.length;
    check(total <= 15000000);
    objects[sha] = raw;
  }
  check(JSON.stringify(await inspect()) === JSON.stringify(observed));
  return { schema: 1, ...observed, capturedAt: now().toISOString(), objects };
}

function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return Object.fromEntries(Object.entries(value));
}
async function receipt(input: unknown) {
  const spec = record(input);
  check(
    typeof spec.path === "string" &&
      isAbsolute(spec.path) &&
      typeof spec.sha256 === "string" &&
      /^[a-f0-9]{64}$/u.test(spec.sha256),
  );
  const file = await open(
    spec.path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.size <= 16000000);
    const bytes = await file.readFile();
    check(createHash("sha256").update(bytes).digest("hex") === spec.sha256);
    return record(parseUniqueJson(bytes.toString("utf8")));
  } finally {
    await file.close();
  }
}

function matchReceipt(r: Record<string, unknown>, pull: NativePullRequestEvidence) {
  const capturedAt = r.capturedAt;
  check(
    pull.head.repository === r.repository &&
      pull.head.sha === r.head &&
      pull.head.tree === r.tree &&
      pull.head.ref === r.ref &&
      pull.base.sha === r.base &&
      pull.base.ref === r.baseRef &&
      typeof capturedAt === "string",
  );
  return capturedAt;
}

/** Enrich only an independently observed pull. The planner still hashes and verifies every raw object. */
export async function attachOriginals(raw: unknown, selection: string | undefined) {
  if (selection === undefined) return raw;
  const evidence = parseReleasePlanEvidence(raw);
  const entries = parseUniqueJson(selection);
  check(
    evidence.provider === "source" &&
      Array.isArray(entries) &&
      entries.length > 0 &&
      entries.length <= 1000,
  );
  const pulls = new Map(evidence.pullRequests.map((p) => [p.number, p]));
  const seen = new Set<number>();
  let total = 0;
  for (const spec of entries) {
    const r = await receipt(spec);
    check(
      r.schema === 1 &&
        r.repository === evidence.repository &&
        typeof r.number === "number" &&
        !seen.has(r.number),
    );
    const pull = pulls.get(r.number);
    check(pull);
    const capturedAt = matchReceipt(r, pull);
    const objects = record(r.objects);
    check(Object.keys(objects).length === pull.originalCommits.length);
    const originalCommits = pull.originalCommits.map((c) => {
      const commitObject = objects[c.sha];
      check(
        c.author === r.author &&
          c.corroboration.kind === "local-git" &&
          typeof commitObject === "string",
      );
      total += commitObject.length;
      check(total <= 64000000);
      return {
        ...c,
        corroboration: {
          kind: "captured" as const,
          capturedAt,
          repository: evidence.repository,
          commitObject,
        },
      };
    });
    seen.add(r.number);
    pulls.set(r.number, { ...pull, originalCommits });
  }
  return { ...evidence, pullRequests: [...pulls.values()] };
}
