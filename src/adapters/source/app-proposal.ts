import { parseImmutableProposal } from "../../domain/proposal/lifecycle-parser.ts";
import type { ProposalObservation } from "../../domain/proposal/lifecycle.ts";
import type { ReleasePublicationAuthorityPort } from "../../ports/publication.ts";
import { proposalContentEquals, proposalIdempotencyKey } from "../../domain/proposal/lifecycle.ts";
import type { ImmutableProposalRecord } from "../../domain/proposal/lifecycle.ts";
import type {
  ProposalCreateRequest,
  ProposalCreateResult,
  ProposalLifecyclePort,
  ProposalObservationRequest,
} from "../../ports/lifecycle.ts";

const api = "https://source.tanstack.com/api/v1/";
const repository = "lhajoosten/rr-v2-qualification";
const appAuthor = "rolling-release[app]";
const actions = ["contents:read", "contents:write", "pulls:read", "pulls:create", "surfaces:write"];
const markerStart = "<!-- rolling-release:v2-proposal:";
const markerEnd = " -->";

export interface SourceAppProposalOptions {
  readonly secret: string;
  readonly installationId: string;
  readonly repositoryId: string;
  readonly request?: typeof fetch;
  readonly now?: () => number;
}
export interface SourceAppProposalLifecyclePort extends ProposalLifecyclePort {
  verifyMergedLanding(
    request: Parameters<ReleasePublicationAuthorityPort["check"]>[0],
  ): Promise<boolean>;
}

interface Pull {
  readonly number: number;
  readonly state: string;
  readonly draft: boolean;
  readonly author: string;
  readonly title: string;
  readonly body: string;
  readonly headRepo: string;
  readonly head: string;
  readonly headSha: string;
  readonly base: string;
  readonly baseSha: string;
  readonly mergeCommitSha: string | null;
  readonly mergedBy?: string;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function object(value: unknown): Record<string, unknown> {
  if (!isObjectRecord(value)) throw new Error("Source returned a malformed record");
  return value;
}
function fullOid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/u.test(value);
}
function pullRefs(p: Record<string, unknown>) {
  if (
    typeof p.headRepo !== "string" ||
    typeof p.head !== "string" ||
    !fullOid(p.headSha) ||
    typeof p.base !== "string" ||
    !fullOid(p.baseSha) ||
    !(p.mergeCommitSha === null || fullOid(p.mergeCommitSha))
  )
    throw new Error("Source pull request refs are malformed");
  return {
    headRepo: p.headRepo,
    head: p.head,
    headSha: p.headSha,
    base: p.base,
    baseSha: p.baseSha,
    mergeCommitSha: p.mergeCommitSha,
  };
}
function isAppDraft(pull: Pull) {
  return (
    pull.draft &&
    pull.author === appAuthor &&
    pull.headRepo === repository &&
    pull.base === "main" &&
    pull.head === "rr-probe/v0.2.1-native"
  );
}
function validNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function parsePull(value: unknown): Pull {
  const p = object(value);
  const number = p.number;
  if (
    !validNumber(number) ||
    typeof p.state !== "string" ||
    typeof p.draft !== "boolean" ||
    typeof p.author !== "string" ||
    typeof p.title !== "string" ||
    typeof p.body !== "string"
  )
    throw new Error("Source pull request readback is malformed");
  return {
    number,
    state: p.state,
    draft: p.draft,
    author: p.author,
    title: p.title,
    body: p.body,
    ...pullRefs(p),
    ...(typeof p.mergedBy === "string" ? { mergedBy: p.mergedBy } : {}),
  };
}
function matches(pull: Pull, request: ProposalCreateRequest): boolean {
  const saved = recordFromBody(pull.body);
  return (
    pull.state === "open" &&
    isAppDraft(pull) &&
    pull.headSha === request.record.head &&
    pull.baseSha === request.record.source &&
    pull.title === request.record.title &&
    saved !== null &&
    proposalContentEquals(saved, request.record)
  );
}
function recordFromBody(body: string): ImmutableProposalRecord | null {
  const start = body.lastIndexOf(markerStart);
  if (start < 0 || !body.endsWith(markerEnd)) return null;
  try {
    const encoded = body.slice(start + markerStart.length, -markerEnd.length);
    const parsed = parseImmutableProposal(
      JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")),
    );
    return parsed;
  } catch {
    return null;
  }
}
function withRecord(body: string, proposal: ImmutableProposalRecord): string {
  const encoded = Buffer.from(JSON.stringify(proposal)).toString("base64url");
  return body + "\n\n" + markerStart + encoded + markerEnd;
}

export function createSourceAppProposalLifecyclePort(
  options: SourceAppProposalOptions,
): SourceAppProposalLifecyclePort {
  if (!/^tsk_[A-Za-z0-9_-]{16,}$/u.test(options.secret))
    throw new Error("Source App proposal adapter requires its protected secret");
  const { installationId, repositoryId } = options;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
  if (!uuid.test(installationId) || !uuid.test(repositoryId))
    throw new Error("Missing protected Source canary binding");
  const fetcher = options.request ?? fetch;
  const now = options.now ?? Date.now;
  let credential: { token: string; expiresAt: number } | undefined;

  async function token(): Promise<string> {
    if (credential && credential.expiresAt > now() + 30_000) return credential.token;
    const response = await fetcher(api + "app/installs/" + installationId + "/token", {
      method: "POST",
      headers: { authorization: "Bearer " + options.secret, "content-type": "application/json" },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Source App token exchange failed");
    const value = object(await response.json());
    const expiresAt =
      typeof value.expiresAt === "number" ? value.expiresAt : Date.parse(String(value.expiresAt));
    if (
      typeof value.token !== "string" ||
      !value.token ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= now() + 30_000 ||
      invalidGrant(value)
    )
      throw new Error("Source App installation grant differs from the reviewed canary scope");
    credential = { token: value.token, expiresAt };
    return value.token;
  }
  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    if (!path.startsWith("repos/" + repository) || path.includes(".."))
      throw new Error("Source App request escaped the private canary");
    const bearer = await token();
    const response = await fetcher(api + path, {
      method,
      headers: {
        authorization: "Bearer " + bearer,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Source App request failed (" + response.status + ")");
    return response.json();
  }
  async function repositoryReady(): Promise<void> {
    const meta = object(await call("GET", "repos/" + repository));
    if (meta.id !== repositoryId || meta.visibility !== "private" || meta.defaultBranch !== "main")
      throw new Error("Source App target is not the exact private v2 canary");
  }
  async function readHead(): Promise<string | null> {
    try {
      const branch = object(await call("GET", "repos/" + repository + "/commits/main"));
      return fullOid(branch.sha) ? branch.sha : null;
    } catch {
      return null;
    }
  }
  async function readPull(number: number): Promise<Pull> {
    return parsePull(await call("GET", "repos/" + repository + "/pulls/" + number));
  }

  async function details(item: unknown): Promise<Pull> {
    const number = object(item).number;
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1)
      throw new Error("Invalid Source PR number");
    const pull = await readPull(number);
    if (pull.number !== number) throw new Error("Source PR readback mismatch");
    return pull;
  }
  async function listOpen(): Promise<Pull[]> {
    const page = object(
      await call("GET", "repos/" + repository + "/pulls?state=open&head=rr-probe%2Fv0.2.1-native"),
    );
    if (!Array.isArray(page.items) || page.next !== null)
      throw new Error("Source returned incomplete draft history");
    return Promise.all(page.items.map(details));
  }
  async function staged(request: ProposalCreateRequest) {
    await repositoryReady();
    const current = await readHead();
    if (current !== request.record.source) return false;
    const commit = object(
      await call("GET", "repos/" + repository + "/commits/" + request.record.head),
    );
    if (
      commit.sha !== request.record.head ||
      commit.tree !== request.record.tree ||
      !Array.isArray(commit.parents) ||
      commit.parents[0] !== request.record.source
    )
      return false;
    return true;
  }
  async function createDraft(request: ProposalCreateRequest): Promise<ProposalCreateResult> {
    const created = object(
      await call("POST", "repos/" + repository + "/pulls", {
        title: request.record.title,
        body: withRecord(request.pullRequestBody, request.record),
        base: "main",
        head: "rr-probe/v0.2.1-native",
        draft: true,
      }),
    );
    const number = created.number;
    if (!validNumber(number)) return { status: "lost" };
    const readback = await readPull(number);
    if (!matches(readback, request)) return { status: "conflict" };
    return { status: "created", proposal: request.record };
  }
  async function create(request: ProposalCreateRequest): Promise<ProposalCreateResult> {
    if (request.record.repository !== repository || request.record.state !== "open")
      return { status: "denied", detail: "Source App proposal is outside the private canary." };
    try {
      if (!(await staged(request))) return { status: "conflict", proposal: request.record };
      const existing = await listOpen();
      if (existing.length > 1) return { status: "conflict" };
      if (existing.length === 1) {
        const pull = existing[0]!;
        if (!matches(pull, request)) return { status: "conflict" };
        return { status: "existing", proposal: recordFromBody(pull.body)! };
      }
      return await createDraft(request);
    } catch (error) {
      return {
        status: "lost",
        detail: error instanceof Error ? error.message : "Source App transport failed",
      };
    }
  }
  type Check = Parameters<ReleasePublicationAuthorityPort["check"]>[0];
  function invalidActor(evidence: Check) {
    return (
      evidence.repository !== repository ||
      evidence.evidence.proposal.repository !== repository ||
      !evidence.evidence.landing.humanMerge ||
      evidence.evidence.landing.author !== appAuthor ||
      evidence.evidence.landing.merger === appAuthor ||
      evidence.evidence.landing.provider !== "source" ||
      evidence.evidence.landing.merger.endsWith("[bot]")
    );
  }
  function mismatchedRecord(pull: Pull, evidence: Check) {
    const saved = recordFromBody(pull.body);
    return (
      pull.headSha !== evidence.evidence.proposal.head ||
      pull.baseSha !== evidence.evidence.proposal.source ||
      pull.mergeCommitSha !== evidence.landingSha ||
      pull.mergedBy !== evidence.evidence.landing.merger ||
      pull.title !== evidence.evidence.proposal.title ||
      saved === null ||
      !proposalContentEquals(saved, evidence.evidence.proposal)
    );
  }
  async function verifyTrees(pull: Pull, evidence: Check) {
    const landing = object(
      await call("GET", "repos/" + repository + "/commits/" + evidence.landingSha),
    );
    const proposal = object(await call("GET", "repos/" + repository + "/commits/" + pull.headSha));
    return (
      landing.sha === evidence.landingSha &&
      landing.tree === evidence.evidence.landing.tree &&
      Array.isArray(landing.parents) &&
      landing.parents[0] === evidence.evidence.landing.previousMain &&
      JSON.stringify(landing.parents) === JSON.stringify(evidence.evidence.landing.parents) &&
      proposal.sha === pull.headSha &&
      proposal.tree === evidence.evidence.proposal.tree
    );
  }
  async function verifyMergedLanding(
    evidence: Parameters<ReleasePublicationAuthorityPort["check"]>[0],
  ): Promise<boolean> {
    try {
      if (invalidActor(evidence)) return false;
      await repositoryReady();
      const page = object(
        await call(
          "GET",
          "repos/" + repository + "/pulls?state=closed&head=rr-probe%2Fv0.2.1-native&base=main",
        ),
      );
      if (!Array.isArray(page.items) || page.next !== null) return false;
      const landed = (await Promise.all(page.items.map(details))).filter(
        (pull) => pull.mergeCommitSha === evidence.landingSha,
      );
      if (landed.length !== 1) return false;
      const pull = landed[0]!;
      if (invalidMergedPull(pull) || mismatchedRecord(pull, evidence)) return false;
      return await verifyTrees(pull, evidence);
    } catch {
      return false;
    }
  }
  return {
    verifyMergedLanding,
    capabilities: {
      createDraft: true,
      atomicCreate: false,
      immutableRefs: true,
      consistentReads: true,
      closePullRequest: false,
    },
    readProtectedHead: readHead,
    async observe(request: ProposalObservationRequest): Promise<ProposalObservation> {
      if (request.repository !== repository)
        return { state: "unknown", detail: "Unsupported Source repository." };
      try {
        await repositoryReady();
        const pulls = await listOpen();
        if (pulls.length > 1)
          return { state: "unknown", detail: "Ambiguous Source draft history." };
        if (pulls.length === 0) return { state: "absent" };
        const pull = pulls[0]!;
        const saved = recordFromBody(pull.body);
        if (!isAppDraft(pull) || !saved || saved.stream !== request.stream)
          return { state: "unknown", detail: "Source draft author or identity is not exact." };
        return { state: "present", proposal: saved };
      } catch (error) {
        return {
          state: "unknown",
          detail: error instanceof Error ? error.message : "Source read failed.",
        };
      }
    },
    create,
  };
}

export function sourceAppProposalIdempotencyKey(request: ProposalCreateRequest): string {
  return proposalIdempotencyKey(request.record);
}

/** Binds V2 publication authority to native App-authored, human-landed Source evidence. */
export function createSourceAppPublicationAuthorityPort(
  options: SourceAppProposalOptions,
): ReleasePublicationAuthorityPort {
  const lifecycle = createSourceAppProposalLifecyclePort(options);
  return {
    readProtectedHead: (repo) => lifecycle.readProtectedHead(repo),
    check: (request) => lifecycle.verifyMergedLanding(request),
  };
}

function invalidGrant(value: Record<string, unknown>) {
  const grantedActions: unknown[] = Array.isArray(value.actions) ? value.actions : [];
  const repos = value.repos;
  return (
    grantedActions.length !== actions.length ||
    !actions.every((action) => grantedActions.includes(action)) ||
    !(repos === "all" || (Array.isArray(repos) && repos.length === 1 && repos[0] === repository))
  );
}

function invalidMergedPull(pull: Pull) {
  return (
    pull.author !== appAuthor ||
    pull.state !== "merged" ||
    pull.draft ||
    pull.headRepo !== repository ||
    pull.base !== "main" ||
    pull.head !== "rr-probe/v0.2.1-native"
  );
}
