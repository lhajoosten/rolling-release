import { execFileSync, spawnSync } from "node:child_process";

import { join } from "node:path";
import { createLivePlanPorts } from "../src/cli/compose.ts";
import { parseReleasePlanEvidence } from "../src/domain/release-plan/evidence.ts";
import { createProposalPort } from "../src/adapters/proposal.ts";
import { planRelease } from "../src/application/plan-release.ts";
import { proposeRelease } from "../src/application/propose-release.ts";
import type { ProposalManifest } from "../src/domain/proposal/model.ts";

import { sourceTarget, releaseFiles, proposalProof } from "./source-target.mjs";
type Target = ReturnType<typeof sourceTarget>;
function git(args: string[], input?: string) {
  return execFileSync("git", args, { encoding: "utf8", input }).trim();
}
function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw Error("Source self-release identity mismatch");
}

// Only materialize a missing object in the disposable checkout when its exact
// bytes match the independently observed native Git identity.
export function originalObject(sha: string, raw: unknown) {
  requireMatch(raw && typeof raw === "object");
  const v = Object.fromEntries(Object.entries(raw)) as Record<string, unknown>;
  requireMatch(v.sha === sha && Array.isArray(v.parents) && v.parents.length === 1);
  requireMatch(typeof v.message === "string" && v.author && typeof v.author === "object");
  const a = Object.fromEntries(Object.entries(v.author)) as Record<string, unknown>;
  const who =
    String(a.name) + " <" + String(a.email) + "> " + String(a.timestamp) + " " + String(a.tz);
  const bytes =
    "tree " +
    String(v.tree) +
    "\nparent " +
    String(v.parents[0]) +
    "\nauthor " +
    who +
    "\ncommitter " +
    who +
    "\n\n" +
    v.message.trimEnd() +
    "\n";
  requireMatch(git(["hash-object", "-t", "commit", "--stdin"], bytes) === sha);
  return bytes;
}

const publicApi = "https://source.tanstack.com/api/v1";
const jobApi = "http://api.tanstack-source.internal/api/v1";
function protectedReader(repository: string): typeof fetch {
  const root = process.env.TSS_FORGE_URL?.replace(/\/$/u, "");
  if (!root) return fetch;
  requireMatch(process.env.TSS_REPO === repository && (root === jobApi || root === publicApi));
  const token = process.env.TSS_TOKEN;
  delete process.env.TSS_TOKEN;
  return async (input, init) => {
    requireMatch(typeof input === "string");
    const url = input;
    requireMatch(
      (url === publicApi + "/repos/" + repository ||
        url.startsWith(publicApi + "/repos/" + repository + "/")) &&
        (!init?.method || init.method === "GET"),
    );
    const headers = new Headers(init?.headers);
    if (token) headers.set("authorization", "Bearer " + token);
    const response = await fetch(root + url.slice(publicApi.length), {
      ...init,
      headers,
      redirect: "error",
    });
    if (!response.ok) console.error("Source read", new URL(url).pathname, response.status);
    return response;
  };
}

// Native rebases can preserve the author but change the committer, which
// the REST representation omits. Fetch only the exact evidenced Git object.
export function fetchOriginal(
  sha: string,
  remote: "origin" | "protected-source",
  cwd = process.cwd(),
) {
  requireMatch(/^[0-9a-f]{40}$/u.test(sha));
  const run = (args: string[]) =>
    spawnSync("git", ["--no-replace-objects", ...args], {
      cwd,
      stdio: "ignore",
      timeout: 30000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    }).status === 0;
  return (
    run(["fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", remote, sha]) &&
    run(["cat-file", "-e", sha + "^{commit}"])
  );
}

async function restore(repository: string, sha: string, reader: typeof fetch) {
  requireMatch(/^[0-9a-f]{40}$/u.test(sha));
  if (
    fetchOriginal(
      sha,
      process.env.TSS_FORGE_URL && repository === "lhajoosten/rolling-release"
        ? "protected-source"
        : "origin",
    )
  )
    return;
  const url = "https://source.tanstack.com/api/v1/repos/" + repository + "/commits/" + sha;
  const response = await reader(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
  requireMatch(response.ok);
  const bytes = originalObject(sha, await response.json());
  requireMatch(git(["hash-object", "-w", "-t", "commit", "--stdin"], bytes) === sha);
}

function stage(target: Target, manifest: ProposalManifest, output: string, title: string) {
  const paths = manifest.files.map((f) => f.path).toSorted();
  requireMatch(
    manifest.repository === target.repo &&
      manifest.provider === "source" &&
      manifest.releaseBranch === "main" &&
      manifest.publishImage,
  );
  const allowed = releaseFiles(target, manifest.scope, manifest.validation);
  requireMatch(
    JSON.stringify(paths) === JSON.stringify([".rolling-release/review.json", ...allowed]),
  );
  const index = (args: string[]) =>
    execFileSync("git", args, {
      encoding: "utf8",
      env: { ...process.env, GIT_INDEX_FILE: join(output, "..", "proposal.index") },
    }).trim();
  index(["read-tree", manifest.source]);
  for (const f of manifest.files) {
    const oid = git(["hash-object", "-w", "--", join(output, f.path)]);
    requireMatch(oid === f.outputOid && f.mode === "regular");
    index(["update-index", "--add", "--cacheinfo", "100644", oid, f.path]);
  }
  requireMatch(index(["write-tree"]) === manifest.tree.oid);
  const date = manifest.date + "T00:00:00Z";
  const name = "rolling-release[app]";
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: name,
    GIT_COMMITTER_NAME: name,
    GIT_AUTHOR_EMAIL: "",
    GIT_COMMITTER_EMAIL: "",
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  const head = execFileSync("git", ["commit-tree", manifest.tree.oid, "-p", manifest.source], {
    env,
    input: title + "\n",
    encoding: "utf8",
  }).trim();
  requireMatch(head === manifest.head);
}

async function collect(expected: string, repository: string) {
  const reader = protectedReader(repository);
  const ports = createLivePlanPorts(process.cwd(), repository, {}, { fetch: reader });
  const evidence = parseReleasePlanEvidence(await ports.readEvidence());
  requireMatch(evidence.source === expected && evidence.repository === repository);
  for (const pull of evidence.pullRequests)
    for (const commit of pull.originalCommits)
      if (!(await ports.git.readCommit(commit.sha))) await restore(repository, commit.sha, reader);
  return { ...ports, readEvidence: () => Promise.resolve(evidence) };
}

export async function selfProposal(expected: string, mode: string, home: string, name?: string) {
  const target = sourceTarget(name);
  requireMatch(
    git(["remote", "get-url", "origin"]) === "https://source.tanstack.com/@" + target.repo + ".git",
  );
  requireMatch(mode === "push" || mode === "preview");
  const pinned = await collect(expected, target.repo);
  const plan = await planRelease(pinned);
  console.log(plan.status, plan.version);
  if (plan.status === "no-release" || plan.status === "pending") return undefined;
  if (plan.status !== "planned") throw Error(JSON.stringify(plan.blockers.map((b) => b.code)));
  if (mode === "preview") return undefined;
  const output = join(home, "proposal");
  const proposal = createProposalPort(process.cwd(), {
    commitIdentity: { name: "rolling-release[app]" },
  });
  const result = await proposeRelease({ ...pinned, proposal }, output);
  if (result.status !== "proposed") {
    const reasons = result.blockers.map((b) => {
      const detail = b.details?.detail ?? "";
      return /^pnpm install --frozen-lockfile --offline --ignore-scripts --ignore-pnpmfile: exit (?:[0-9]+|ENOENT|EACCES|ETIMEDOUT)$/u.test(
        detail,
      )
        ? b.code + " " + detail
        : b.code;
    });
    throw Error(JSON.stringify(reasons));
  }
  requireMatch(
    result.manifest.source === expected && result.manifest.plan.version === plan.version,
  );
  stage(target, result.manifest, output, plan.title);
  console.log(proposalProof(target, expected, result.manifest.head, result.digest));
  return result;
}

if (import.meta.main)
  await selfProposal(
    process.argv[2] ?? "",
    process.argv[3] ?? "",
    process.env.HOME ?? "",
    process.argv[4],
  );
