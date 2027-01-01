// Protected App worker, run outside CI in a disposable, trusted main checkout.
// Never put the account-wide installation credential in a repository secret.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selfProposal } from "./source-self.ts";

const repo = "lhajoosten/rolling-release";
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
        "contents:read,contents:write,pulls:create,pulls:read,surfaces:write",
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
export function exactDraft(p: Row, d: Draft) {
  return (
    p.author === "rolling-release[app]" &&
    p.state === "open" &&
    p.draft === true &&
    p.headRepo === repo &&
    p.head === branch &&
    p.base === "main" &&
    p.headSha === d.head &&
    p.baseSha === d.source &&
    p.title === d.title &&
    p.body === d.body
  );
}
function stage(token: string, d: Draft) {
  const ref = "refs/heads/" + branch;
  const prior = read("git", "ls-remote", origin, ref);
  if (prior) {
    check(prior === d.head + "\t" + ref);
    return;
  }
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
    execFileSync("git", ["push", origin, d.head + ":" + ref], {
      env,
      stdio: "ignore",
      timeout: 30000,
    });
  } catch {
    throw Error("Source App could not stage the exact proposal");
  }
  check(read("git", "ls-remote", origin, ref) === d.head + "\t" + ref);
}
async function publishDraft(d: Draft) {
  const token = await installation();
  const path = "repos/" + repo;
  const target = await request(token, path);
  check(
    target.id === "d980dbb9-ab0a-4bab-a390-280d782b5072" &&
      target.defaultBranch === "main" &&
      target.visibility === "public",
  );
  check((await request(token, path + "/commits/main")).sha === d.source);
  const list = await request(token, path + "/pulls?state=open");
  check(Array.isArray(list.items) && list.next === null);
  const existing = list.items.map(row).filter((item) => item.head === branch);
  check(existing.length <= 1);
  if (!existing.length) stage(token, d);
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
  check(exactDraft(await request(token, path + "/pulls/" + String(pr.number)), d));
  console.log("Verified Source App draft", pr.number, d.head);
}
async function runApp(source: string) {
  check(/^[0-9a-f]{40}$/u.test(source) && read("git", "rev-parse", "HEAD") === source);
  check(read("git", "remote", "get-url", "origin") === origin);
  const log = await waitForRun(source);
  if (!log.includes("RR_PROPOSAL_READY")) throw Error("Protected job supplied no proposal");
  const result = await selfProposal(source, "push", mkdtempSync(join(tmpdir(), "rr-self-")));
  check(result);
  const { manifest, pullRequestBody } = result;
  const proof = ["RR_PROPOSAL_READY", source, manifest.head, result.digest].join(" ");
  check(log.split("\n").some((line) => line.endsWith("\t" + proof)));
  await publishDraft({
    source,
    head: manifest.head,
    title: "chore(release): v" + manifest.plan.version,
    body: pullRequestBody.trimEnd(),
  });
}
if (import.meta.main) await runApp(process.argv[2] ?? "");
