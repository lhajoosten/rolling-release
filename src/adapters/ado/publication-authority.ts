import { azureRead } from "./read.ts";
import { parseUniqueJson } from "../../domain/config/unique-json.ts";
import type { ReleasePublicationAuthorityPort } from "../../ports/publication.ts";
export interface AzurePublicationAuthorityOptions {
  readonly organization: string;
  readonly project: string;
  readonly projectId: string;
  readonly repositoryId: string;
  readonly repository: string;
  readonly expectedBuildServiceId: string;
  readonly pullRequestId: number;
  readonly sourceRefName: string;
  readonly accessToken?: string;
  readonly fetch?: typeof fetch;
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : null;
}
function rows(v: unknown): Record<string, unknown>[] | null {
  const p = obj(v);
  if (!p || !Array.isArray(p.value)) return null;
  const a = p.value.map(obj);
  return a.every((x): x is Record<string, unknown> => x !== null) ? a : null;
}
function refSha(a: Record<string, unknown>[], n: string): string | null {
  const f = a.filter((x) => x.name === n);
  return f.length === 1 && typeof f[0]?.objectId === "string" ? f[0].objectId : null;
}
function invalidProject(o: AzurePublicationAuthorityOptions) {
  return (
    !/^[a-z0-9][a-z0-9-]*$/u.test(o.organization) ||
    !/^[a-z0-9][a-z0-9-]*$/u.test(o.project) ||
    !uuid.test(o.projectId) ||
    !uuid.test(o.repositoryId) ||
    !uuid.test(o.expectedBuildServiceId)
  );
}
export function createAzurePublicationAuthorityPort(
  o: AzurePublicationAuthorityOptions,
): ReleasePublicationAuthorityPort {
  if (
    invalidProject(o) ||
    !Number.isSafeInteger(o.pullRequestId) ||
    o.pullRequestId < 1 ||
    !o.sourceRefName.startsWith("refs/heads/") ||
    o.repository !== `${o.organization}/${o.project}/rr-v2-qualification`
  )
    throw new Error("Invalid Azure publication authority scope");
  const fetcher = o.fetch ?? fetch,
    token = o.accessToken ?? "",
    collection = `https://dev.azure.com/${o.organization}`,
    project = `${collection}/${o.projectId}`,
    git = `${project}/_apis/git/repositories/${o.repositoryId}`;
  async function get(path: string, version = "7.1"): Promise<unknown> {
    if (!token) throw new Error("Azure authority token unavailable");
    const r = await fetcher(
      path + (path.includes("?") ? "&" : "?") + "api-version=" + version,
      azureRead(token),
    );
    if (r.status !== 200) throw new Error("Azure authority read failed");
    if (r.headers.has("x-ms-continuationtoken") || r.headers.has("content-range"))
      throw new Error("Azure authority response was paginated");
    return parseUniqueJson(await r.text());
  }
  async function authentic() {
    const d = obj(
      await get(
        `${collection}/_apis/connectionData?connectOptions=1&lastChangeId=-1&lastChangeId64=-1`,
        "7.1-preview.1",
      ),
    );
    return obj(d?.authenticatedUser)?.id === o.expectedBuildServiceId;
  }
  async function mainHead() {
    if (!(await authentic())) return null;
    const r = rows(await get(`${git}/refs?filter=heads/main`));
    return r ? refSha(r, "refs/heads/main") : null;
  }
  async function policiesReady(id: number) {
    const cs = rows(await get(`${project}/_apis/policy/configurations`, "7.1-preview.1")),
      es = rows(
        await get(
          `${project}/_apis/policy/evaluations?artifactId=${encodeURIComponent(`vstfs:///CodeReview/CodeReviewId/${o.projectId}/${id}`)}`,
          "7.1-preview.1",
        ),
      );
    if (!cs || !es) return false;
    const applied = cs.filter((c) => {
      if (c.isEnabled !== true || c.isBlocking !== true) return false;
      const s = obj(c.settings)?.scope;
      return (
        Array.isArray(s) &&
        s.some((x) => {
          const a = obj(x);
          return (
            a?.repositoryId === o.repositoryId &&
            a.matchKind === "Exact" &&
            (a.refName === "refs/heads/main" || a.refName === o.sourceRefName)
          );
        })
      );
    });
    for (const c of applied) {
      const s = obj(c.settings),
        t = obj(c.type);
      if (t?.id === "fa4e907d-c16b-4a4c-9dfa-4906e5d171dd" && s?.minimumApproverCount !== 0)
        return false;
      const e = es.find((x) => obj(x.configuration)?.id === c.id);
      if (!e || e.status !== "approved") return false;
    }
    return true;
  }

  type Check = Parameters<ReleasePublicationAuthorityPort["check"]>[0];
  function wrongLanding(q: Check) {
    const l = q.evidence.landing;
    return (
      q.repository !== o.repository ||
      l.provider !== "azure-devops" ||
      q.landingSha !== l.sha ||
      q.previousMain !== l.previousMain ||
      l.requiredApprovals !== 0 ||
      l.approvals.length !== 0 ||
      !l.humanMerge
    );
  }
  async function repositoryMatches() {
    const r = obj(await get(git)),
      rp = obj(r?.project);
    if (
      r?.id !== o.repositoryId ||
      r.name !== "rr-v2-qualification" ||
      rp?.id !== o.projectId ||
      rp.name !== o.project ||
      r.defaultBranch !== "refs/heads/main" ||
      r.isDisabled !== false
    )
      return false;
    return true;
  }
  type Row = Record<string, unknown>;
  function wrongPull(pr: Row) {
    const prr = obj(pr.repository);
    return (
      prr?.id !== o.repositoryId ||
      pr.pullRequestId !== o.pullRequestId ||
      pr.status !== "completed" ||
      pr.mergeStatus !== "succeeded" ||
      pr.isDraft !== false ||
      pr.sourceRefName !== o.sourceRefName ||
      pr.targetRefName !== "refs/heads/main"
    );
  }
  function wrongProposal(pr: Row, q: Check) {
    const { proposal: p, landing: l } = q.evidence;
    const source = obj(pr.lastMergeSourceCommit),
      base = obj(pr.lastMergeTargetCommit),
      merged = obj(pr.lastMergeCommit);
    return (
      pr.title !== p.title ||
      pr.description !== p.body ||
      source?.commitId !== p.head ||
      base?.commitId !== l.previousMain ||
      merged?.commitId !== l.sha
    );
  }
  function wrongMerge(pr: Row, q: Check) {
    const l = q.evidence.landing,
      by = obj(pr.closedBy),
      co = obj(pr.completionOptions);
    return (
      typeof by?.id !== "string" ||
      by.id === o.expectedBuildServiceId ||
      !co ||
      (l.mergeMethod === "squash" && co.mergeStrategy !== "squash") ||
      (l.mergeMethod === "merge" && co.mergeStrategy !== "noFastForward")
    );
  }
  function wrongCommit(commit: Row | null, q: Check) {
    const { proposal: p, landing: l } = q.evidence,
      parents = commit?.parents;
    return (
      commit?.commitId !== l.sha ||
      commit.treeId !== l.tree ||
      !Array.isArray(parents) ||
      JSON.stringify(parents) !== JSON.stringify(l.parents) ||
      parents[0] !== l.previousMain ||
      l.tree !== p.tree
    );
  }
  function invalidReview(pr: Row, q: Check) {
    return wrongPull(pr) || wrongProposal(pr, q) || wrongMerge(pr, q);
  }
  async function verify(q: Check) {
    if (wrongLanding(q) || !(await authentic()) || !(await repositoryMatches())) return false;
    const { proposal: p, landing: l } = q.evidence;
    const [pv, rv, cv] = await Promise.all([
        get(`${git}/pullrequests/${o.pullRequestId}`),
        get(`${git}/refs?filter=heads/`),
        get(`${git}/commits/${l.sha}`),
      ]),
      pr = obj(pv),
      refs = rows(rv);
    if (
      !pr ||
      !refs ||
      invalidReview(pr, q) ||
      wrongCommit(obj(cv), q) ||
      refSha(refs, "refs/heads/main") !== q.protectedHead ||
      refSha(refs, o.sourceRefName) !== p.head
    )
      return false;
    return policiesReady(o.pullRequestId);
  }
  return {
    readProtectedHead: async (repository) => (repository === o.repository ? mainHead() : null),
    check: async (q) => {
      try {
        return (await authentic()) && (await verify(q));
      } catch {
        return false;
      }
    },
  };
}
