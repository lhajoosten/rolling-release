// Standalone script for a reviewed, protected manual Source job. Never check out proposal code.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const branch = "rr-preview/next";
type Data = Record<string, unknown>;
type Draft = { base: "main"; head: typeof branch; title: string; body: string; draft: true };
interface Preview {
  repo: string;
  source: string;
  head: string;
  tree: string;
  title: string;
  body: string;
}
export interface SourcePreviewPort {
  refs(): Promise<{ main: string; preview: string }>;
  get(path: string): Promise<unknown>;
  create(draft: Draft): Promise<unknown>;
}

function requireProof(value: unknown, code: string): asserts value {
  if (!value) throw Error("RR_PREVIEW_" + code);
}
function row(value: unknown): Data {
  requireProof(value && typeof value === "object" && !Array.isArray(value), "DATA");
  return Object.fromEntries(Object.entries(value));
}
function oid(value: unknown, size: number): string {
  requireProof(
    typeof value === "string" &&
      value.length === size &&
      /^[a-f0-9]+$/u.test(value) &&
      !/^0+$/u.test(value),
    "OID",
  );
  return value;
}

// Pin bytes from an independent trusted run, including the display text outside the manifest digest.
export function readPreview(raw: string, pin: string, repo: string): Preview {
  requireProof(createHash("sha256").update(raw).digest("hex") === pin, "DIGEST");
  const result = row(JSON.parse(raw));
  const m = row(result.manifest);
  requireProof(
    result.status === "proposed" && m.provider === "source" && m.releaseBranch === "main",
    "PLAN",
  );
  requireProof(
    repo === m.repository && /^[\w-]+\/[\w.-]+$/u.test(repo) && !repo.includes(".."),
    "REPO",
  );
  const size = m.objectFormat === "sha1" ? 40 : 64;
  requireProof(m.objectFormat === "sha1" || m.objectFormat === "sha256", "FORMAT");
  const version = row(m.plan).version;
  requireProof(
    typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(version),
    "VERSION",
  );
  const body = result.pullRequestBody;
  requireProof(typeof body === "string" && body.trim().length && body.length <= 4000, "BODY");
  return {
    repo,
    source: oid(m.source, size),
    head: oid(m.head, size),
    tree: oid(row(m.tree).oid, size),
    title: "chore(release): v" + version,
    body: body.trimEnd(),
  };
}
function protectedRefs(rules: unknown) {
  requireProof(Array.isArray(rules), "POLICY");
  for (const name of ["main", branch]) {
    const matches = rules.map(row).filter((rule) => rule.pattern === name);
    const r = matches[0];
    requireProof(
      matches.length === 1 &&
        r?.requirePull === true &&
        r.requireUpToDate === true &&
        r.dismissStaleApprovals === true,
      "UNPROTECTED",
    );
    requireProof(
      typeof r.requiredApprovals === "number" &&
        Number.isSafeInteger(r.requiredApprovals) &&
        r.requiredApprovals >= 1,
      "MUTABLE",
    );
  }
}
async function verifyRefs(p: Preview, api: SourcePreviewPort) {
  const refs = await api.refs();
  requireProof(refs.main === p.source && refs.preview === p.head, "STALE");
}
async function verifySource(p: Preview, api: SourcePreviewPort) {
  protectedRefs(await api.get("/ci/rules"));
  const c = row(await api.get("/commits/" + p.head));
  requireProof(c.sha === p.head && c.tree === p.tree, "TREE");
  requireProof(
    Array.isArray(c.parents) && c.parents.length === 1 && c.parents[0] === p.source,
    "PARENT",
  );
  await verifyRefs(p, api);
}
function numberOf(value: unknown) {
  const n = row(value).number;
  requireProof(typeof n === "number" && Number.isSafeInteger(n) && n > 0, "NUMBER");
  return n;
}
async function list(api: SourcePreviewPort, state: "open" | "closed") {
  const page = row(await api.get("/pulls?state=" + state + "&head=" + encodeURIComponent(branch)));
  requireProof(Array.isArray(page.items) && page.next === null, "PARTIAL");
  const rows = page.items.map(row);
  requireProof(
    rows.every((pr) => typeof pr.head === "string" && pr.head.length > 0),
    "PARTIAL",
  );
  return rows.filter((pr) => pr.head === branch);
}
async function observe(api: SourcePreviewPort) {
  const closed = await list(api, "closed");
  const open = await list(api, "open");
  requireProof(!closed.length && open.length <= 1, "CONFLICT");
  return open.length ? numberOf(open[0]) : null;
}
async function checkDraft(api: SourcePreviewPort, p: Preview, id: number) {
  const pr = row(await api.get("/pulls/" + String(id)));
  requireProof(pr.number === id && pr.author === "tanstack-source" && pr.by === pr.author, "OWNER");
  requireProof(pr.headRepo === p.repo && pr.head === branch && pr.headSha === p.head, "HEAD");
  requireProof(pr.base === "main" && pr.baseSha === p.source, "BASE");
  requireProof(
    pr.draft === true && pr.state === "open" && pr.autoMerge === null && pr.mergeQueue === null,
    "ACTIVE",
  );
  requireProof(pr.title === p.title && pr.body === p.body, "EDITED");
}
async function createOnce(api: SourcePreviewPort, p: Preview) {
  let receipt: unknown;
  try {
    receipt = await api.create({
      head: branch,
      base: "main",
      title: p.title,
      body: p.body,
      draft: true,
    });
  } catch (error) {
    const recovered = await observe(api);
    if (recovered === null) throw error;
    return recovered;
  }
  return numberOf(receipt);
}

// A stale draft is inert. Never make it ready, repair it, merge it or grant publication authority.
export async function openPreview(p: Preview, api: SourcePreviewPort) {
  const current = await observe(api);
  await verifySource(p, api);
  const id = current ?? (await createOnce(api, p));
  requireProof((await observe(api)) === id, "AMBIGUOUS");
  await checkDraft(api, p, id);
  await verifySource(p, api);
  return id;
}
// Source may attest an internal route. Never infer it from the proposed checkout.
export function verifyForge(base: string, attested: string | undefined) {
  requireProof(base === attested, "JOB");
  const url = new URL(base);
  requireProof(
    /^https?:\/\/[a-z0-9.-]+(?::[0-9]+)?\/api\/v1\/?$/iu.test(base) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && url.hostname.replace(/\.$/u, "") !== "source.tanstack.com")),
    "HOST",
  );
}

function jobPort(repo: string): SourcePreviewPort {
  const base = process.env.TSS_FORGE_URL;
  const token = process.env.TSS_TOKEN;
  requireProof(
    base &&
      token &&
      process.env.TANSTACK_SOURCE_JOB_ID &&
      process.env.TANSTACK_SOURCE_REPOSITORY === repo,
    "JOB",
  );
  verifyForge(base, process.env.RR_PREVIEW_FORGE);
  async function request(path: string, draft?: Draft) {
    const res = await fetch(String(base).replace(/\/$/u, "") + "/repos/" + repo + path, {
      method: draft ? "POST" : "GET",
      headers: { authorization: "Bearer " + String(token), "content-type": "application/json" },
      ...(draft ? { body: JSON.stringify(draft) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    requireProof(
      res.ok,
      (draft ? "CREATE_" : path === "/ci/rules" ? "POLICY_" : "READ_") + String(res.status),
    );
    return res.json();
  }
  return {
    get: (path) => request(path),
    create: (draft) => request("/pulls", draft),
    refs: async () => {
      const lines = execFileSync(
        "git",
        ["ls-remote", "--refs", "origin", "refs/heads/main", "refs/heads/" + branch],
        { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] },
      )
        .trim()
        .split("\n");
      requireProof(lines.length === 2, "REFS");
      const refs = Object.fromEntries(lines.map((line) => line.split("\t").toReversed()));
      return {
        main: String(refs["refs/heads/main"]),
        preview: String(refs["refs/heads/" + branch]),
      };
    },
  };
}
if (import.meta.main) {
  try {
    const [file, pin] = process.argv.slice(2);
    const repo = process.env.TSS_REPO;
    requireProof(
      file && pin && repo && process.env.RR_PREVIEW_CONTEXT === "protected-manual",
      "CONTEXT",
    );
    const p = readPreview(readFileSync(file, "utf8"), pin, repo);
    const id = await openPreview(p, jobPort(repo));
    console.log(JSON.stringify({ draft: id, source: p.source, head: p.head, tree: p.tree }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    console.error(/^RR_PREVIEW_[A-Z0-9_]+$/u.test(message) ? message : "RR_PREVIEW_UNVERIFIED");
    process.exitCode = 1;
  }
}
