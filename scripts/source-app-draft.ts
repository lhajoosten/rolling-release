// Protected App worker, run outside CI in a disposable, trusted main checkout.
// Never put the account-wide installation credential in a repository secret.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { selfProposal } from "./source-self.ts";

import { exactDraft, refreshDraft, type Checkpoint } from "./source-refresh.ts";
import { sourceTarget, proposalProof, verifyRunLog } from "./source-target.mjs";
export { exactDraft };
const selected = sourceTarget(import.meta.main ? process.argv[4] : undefined);
const repo = selected.repo;
const origin = "https://source.tanstack.com/@" + repo + ".git";
const branch = "release/next";
const api = "https://source.tanstack.com/api/v1/";
type Row = Record<string, unknown>;
type Draft = { source: string; head: string; title: string; body: string };
function check(v: unknown): asserts v {
  if (!v) throw Error("Source App proposal verification failed");
}
function row(v: unknown): Row {
  check(v && typeof v === "object" && !Array.isArray(v));
  return Object.fromEntries(Object.entries(v));
}
function read(command: string, ...args: string[]) {
  return execFileSync(command, args, {
    encoding: "utf8",
    timeout: 30000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
async function request(token: string, path: string, body?: unknown) {
  const response = await fetch(api + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw Error("Source App request returned " + String(response.status));
  return row(await response.json());
}
async function installation() {
  const app = read("src", "app", "list", "-R", repo)
    .split("\n")
    .filter((line) => line.startsWith("rolling-release\t"));
  const id = app[0]?.split("\t").at(-1);
  check(app.length === 1 && id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id));
  const self = repo === "lhajoosten/rolling-release";
  if (self) check(id === "27ba623e-1f3a-43ad-881f-fed6f072e31b");
  const secret = read(
    "secret-tool",
    "lookup",
    "service",
    "source-app-pilot",
    "app",
    "rolling-release",
  );
  check(/^tsk_[A-Za-z0-9_-]{16,}$/u.test(secret));
  const grant = await request(secret, "app/installs/" + id + "/token", {});
  check(
    Array.isArray(grant.actions) &&
      grant.actions.map(String).toSorted().join(",") ===
        (self
          ? "contents:read,contents:write,issues:comment,issues:create,issues:read,issues:triage,pulls:create,pulls:read,surfaces:write"
          : "contents:read,contents:write,issues:comment,issues:read,pulls:create,pulls:read,surfaces:write"),
  );
  check(grant.repos === "all" && typeof grant.token === "string" && grant.token.length > 16);
  return grant.token;
}
function confirmedRun(source: string) {
  const raw = read(
    "src",
    "run",
    "list",
    "-R",
    repo,
    "-w",
    "rolling-release",
    "-b",
    "main",
    "-e",
    "push",
    "-c",
    source,
    "-L",
    "1",
    "--json",
    "databaseId,headSha,event,conclusion",
  );
  const runs: unknown = JSON.parse(raw);
  check(Array.isArray(runs));
  if (!runs.length) return null;
  const run = row(runs[0]);
  check(run.headSha === source && run.event === "push");
  if (!run.conclusion) return null;
  check(run.conclusion === "success" && typeof run.databaseId === "string");
  return read("src", "run", "view", run.databaseId, "-R", repo, "--log");
}
async function waitForRun(source: string) {
  for (let i = 0; i < 75; i++) {
    const log = confirmedRun(source);
    if (log !== null) return log;
    await delay(10000);
  }
  throw Error("Protected proposal run did not complete");
}
function stage(token: string, d: Draft) {
  const ref = "refs/heads/" + branch;
  const prior = read("git", "ls-remote", origin, ref);
  if (prior) {
    check(prior === d.head + "\t" + ref);
    return;
  }
  pushRef(token, [d.head + ":" + ref]);
  check(read("git", "ls-remote", origin, ref) === d.head + "\t" + ref);
}
function pushRef(token: string, args: string[]) {
  const env = {
    ...process.env,
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "http.https://source.tanstack.com/.extraheader",
    GIT_CONFIG_VALUE_0: "Authorization: Bearer " + token,
    GIT_CONFIG_KEY_1: "credential.helper",
    GIT_CONFIG_VALUE_1: "",
    GIT_CONFIG_KEY_2: "http.followRedirects",
    GIT_CONFIG_VALUE_2: "false",
    GIT_TERMINAL_PROMPT: "0",
  };
  try {
    execFileSync("git", ["push", "--no-follow-tags", origin, ...args], {
      env,
      stdio: "ignore",
      timeout: 30000,
    });
  } catch {
    throw Error("Source App could not stage the exact proposal");
  }
}
async function publishDraft(d: Draft & { tree: string; digest: string }, receipt?: string) {
  const token = await installation();
  const path = "repos/" + repo;
  const target = await request(token, path);
  check(
    target.id === selected.id && target.defaultBranch === "main" && target.visibility === "public",
  );
  check((await request(token, path + "/commits/main")).sha === d.source);
  const list = await request(token, path + "/pulls?state=open");
  check(Array.isArray(list.items) && list.next === null);
  const existing = list.items.map(row).filter((item) => item.head === branch);
  check(existing.length <= 1);
  if (receipt) {
    const old = loadReceipt(receipt);
    check(existing.length === 1 && existing[0]?.number === old.number);
    await refresh(token, old, { ...d, number: old.number }, receipt);
  } else if (!existing.length) stage(token, d);
  check((await request(token, path + "/commits/main")).sha === d.source);
  const pr =
    existing[0] ??
    (await request(token, path + "/pulls", {
      base: "main",
      head: branch,
      draft: true,
      title: d.title,
      body: d.body,
    }));
  check(typeof pr.number === "number" && Number.isSafeInteger(pr.number));
  check(exactDraft(await request(token, path + "/pulls/" + String(pr.number)), d, selected));
  console.log("Verified Source App draft", pr.number, d.head);
}
async function runApp(source: string) {
  check(/^[0-9a-f]{40}$/u.test(source) && read("git", "rev-parse", "HEAD") === source);
  check(read("git", "remote", "get-url", "origin") === origin);
  const log = await waitForRun(source);
  if (!log.includes("RR_PROPOSAL_READY")) throw Error("Protected job supplied no proposal");
  const result = await selfProposal(source, "push", mkdtempSync(join(tmpdir(), "rr-self-")), repo);
  check(result);
  const { manifest, pullRequestBody } = result;
  verifyRunLog(log, proposalProof(selected, source, manifest.head, result.digest));
  const delivery = process.env.RR_DELIVER_TAG;
  if (delivery)
    check(repo === "lhajoosten/rolling-release" && delivery === "v" + manifest.plan.version);
  await publishDraft(
    {
      source,
      head: manifest.head,
      tree: manifest.tree.oid,
      digest: result.digest,
      title: "chore(release): v" + manifest.plan.version,
      body: pullRequestBody.trimEnd(),
    },
    process.argv[3],
  );
  if (delivery) {
    const script = fileURLToPath(new URL("./source-delivery.ts", import.meta.url));
    execFileSync(
      "flock",
      ["-n", join(homedir(), ".rr-delivery.lock"), process.execPath, script, delivery, "--follow"],
      { stdio: "inherit" },
    );
  }
}

function loadReceipt(file: string): Checkpoint {
  const saved = row(JSON.parse(readFileSync(file, "utf8")));
  const { number, source, head, tree, digest, title, body } = saved;
  check(typeof number === "number" && Number.isSafeInteger(number) && number > 0);
  check(typeof digest === "string" && /^sha256:[a-f0-9]{64}$/u.test(digest));
  check(typeof source === "string" && typeof head === "string" && typeof tree === "string");
  check(typeof title === "string" && typeof body === "string");
  return { number, source, head, tree, digest, title, body };
}
function proofMatches(p: Checkpoint, log: string | null) {
  check(log);
  verifyRunLog(log, proposalProof(selected, p.source, p.head, p.digest));
  const actual = read("git", "log", "-1", "--format=%P %T %an %s", p.head);
  return actual === [p.source, p.tree, "rolling-release[app]", p.title].join(" ");
}
async function issueHistory(token: string, path: string) {
  const res = await fetch(api + path + "/revisions", {
    headers: { authorization: "Bearer " + token },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  check(res.ok);
  const items: unknown = await res.json();
  check(Array.isArray(items));
  return items.map(row);
}
async function editBody(token: string, path: string, body: string) {
  const res = await fetch(api + path, {
    method: "PATCH",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ body }),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error("Source App edit HTTP " + String(res.status));
}
async function refresh(token: string, old: Checkpoint, next: Checkpoint, receipt: string) {
  const repoPath = "repos/" + repo;
  const issue = repoPath + "/issues/" + String(old.number);
  const pull = repoPath + "/pulls/" + String(old.number);
  const ref = "refs/heads/" + branch;
  const snapshot = async () => {
    const [p, main] = await Promise.all([
      request(token, pull),
      request(token, repoPath + "/commits/main"),
    ]);
    check(typeof main.sha === "string");
    return {
      pull: p,
      main: main.sha,
      ref: read("git", "ls-remote", origin, ref).split("\t")[0] ?? "",
    };
  };
  const unchanged = async () => {
    const [history, current] = await Promise.all([
      issueHistory(token, issue),
      request(token, issue),
    ]);
    check(
      history.length === 0 &&
        current.author === "rolling-release[app]" &&
        current.title === old.title &&
        current.body === old.body &&
        current.state === "open",
    );
  };
  const outcome = await refreshDraft(
    old,
    next,
    {
      read: snapshot,
      verify: async (p) => proofMatches(p, confirmedRun(p.source)),
      prepare: async () => {
        await unchanged();
        const file = receipt + "." + next.head;
        const data = JSON.stringify(next);
        try {
          writeFileSync(file, data, { flag: "wx", mode: 0o600, flush: true });
        } catch {
          check(readFileSync(file, "utf8") === data);
        }
        return async (body) => {
          await unchanged();
          await editBody(token, issue, body);
        };
      },
      push: async (lease, spec) => pushRef(token, [lease, spec]),
    },
    selected,
  );
  const history = await issueHistory(token, issue);
  check(
    history.length === 1 &&
      history[0]?.body === old.body &&
      history[0].editor === "rolling-release[app]",
  );
  console.log("Verified Source refresh", outcome, old.number, next.head);
}
if (import.meta.main) await runApp(process.argv[2] ?? "");
