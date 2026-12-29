import { isFullGitObjectId } from "../git.ts";
import { repoName } from "../controller/remote.ts";
import { readSourceResponse } from "./read.ts";

export const selfRepository = "lhajoosten/rolling-release";
export const selfRepositoryId = "d980dbb9-ab0a-4bab-a390-280d782b5072";
export const pilotRepository = "lhajoosten/source-app-pilot";
export const pilotRepositoryId = "11719152-f6ba-441b-b92a-0b72d1a4cce5";
const pilotInstallation = "27ba623e-1f3a-43ad-881f-fed6f072e31b";
const api = "https://source.tanstack.com/api/v1/";
const stableTag = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const readActions = ["pulls:read", "contents:read"] as const;
const pilotActions = [...readActions, "contents:write", "pulls:create", "surfaces:write"] as const;

type Read =
  | { kind: "pilot-commit"; head: string }
  | { kind: "pull"; number: number }
  | { kind: "release"; tag: string };
type SourceReaderOptions = {
  request?: typeof fetch;
  disposablePilot?: {
    repository: string;
    installation: string;
    pickedRepositories?: string | undefined;
  };
  selfConsumer?: true;
};

export function sourceObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid Source response");
  return Object.fromEntries(Object.entries(raw));
}

export function sourceNumber(raw: unknown): number {
  const number = typeof raw === "string" && /^[1-9]\d*$/u.test(raw) ? Number(raw) : raw;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1)
    throw new Error("Invalid Source pull request number");
  return number;
}

export function sourceLandingPath(path: string) {
  return /^\/pulls(?:\?state=closed(?:&cursor=[1-9]\d*)?|\/[1-9]\d*)$/u.test(path);
}

export function sourceCommit(raw: unknown, head: string) {
  const commit = checkedCommitTree(raw, head);
  const parents: unknown = commit.parents;
  if (
    !Array.isArray(parents) ||
    parents.length > 16 ||
    !parents.every(
      (parent: unknown): parent is string =>
        isFullGitObjectId(parent) && parent.length === head.length,
    )
  )
    throw new Error("Source commit detail did not verify the exact PR head parents");
  return { tree: commit.tree, parents };
}

function checkedCommitTree(raw: unknown, head: string) {
  const commit = sourceObject(raw);
  if (commit.sha !== head || !isFullGitObjectId(commit.tree) || commit.tree.length !== head.length)
    throw new Error("Source commit detail did not verify the exact PR head tree");
  return { tree: commit.tree, parents: commit.parents };
}

export function mergedPull(raw: unknown, expected: number) {
  const pull = sourceObject(raw);
  const identity = pullIdentity(pull, expected);

  const mergedBy = mergeDetails(pull, expected);
  if (
    typeof pull.title !== "string" ||
    typeof pull.body !== "string" ||
    typeof pull.head !== "string" ||
    !pull.head ||
    !(pull.author === null || typeof pull.author === "string")
  )
    throw new Error("Missing or unsupported merged Source pull request #" + expected);
  return {
    number: expected,
    title: pull.title,
    body: pull.body,
    author: pull.author,
    mergedBy,
    headRef: pull.head,
    headRepository: pull.headRepo,
    ...identity,
  };
}

class SourceReadError extends Error {
  readonly status: number;

  constructor(status: number, path: string) {
    super(
      status === 401 || status === 403
        ? "Source refused installation access (" + status + ")"
        : "Source request failed (" + status + ")",
    );
    this.message += " at " + path;
    this.status = status;
  }
}

export class SourceReader {
  readonly #repository: string;
  readonly #install: string;
  readonly #secret: string;
  readonly #fetch: typeof fetch;
  readonly #canPropose: boolean;
  readonly #actions: readonly string[];
  readonly #publicPreview: boolean;
  readonly #picked: readonly string[];
  #token: Promise<{ token: string; expiresAt: number }> | undefined;

  constructor(
    repository: string,
    install: string,
    secret: string,
    options: SourceReaderOptions = {},
  ) {
    this.#repository = repoName(repository);
    this.#publicPreview = options.selfConsumer === true;
    if (options.selfConsumer && (this.#repository !== selfRepository || options.disposablePilot))
      throw new Error("Source self-consumer requires the exact provider repository");
    if (!this.#publicPreview && (!/^[\w-]{1,128}$/u.test(install) || !secret))
      throw new Error("Source requires an installation ID and app secret");
    this.#install = install;
    this.#secret = secret;
    const { pilot, canPropose } = pilotAccess(this.#repository, install, options);
    this.#canPropose = canPropose;

    this.#picked = pickedRepositories(this.#repository, pilot);

    this.#actions = pilot ? pilotActions : readActions;
    this.#fetch = options.request ?? fetch;
  }

  get repository() {
    return this.#repository;
  }

  async #request(operation: "mint" | Read, token?: string): Promise<unknown> {
    const repo = "repos/" + this.#repository + "/";
    let path: string;
    let method: "GET" | "POST" = "GET";
    if (operation === "mint") {
      path = "app/installs/" + this.#install + "/token";
      method = "POST";
      token = this.#secret;
    } else path = readPath(operation, this.#canPropose, repo);

    if (!token && !this.#publicPreview)
      throw new Error("Source request requires an installation credential");
    return this.#exchange(path, method, token);
  }

  async #exchange(
    path: string,
    method: "GET" | "POST" | "PUT",
    token: string | undefined,
    body?: string | ArrayBuffer,
  ) {
    const request = () =>
      this.#fetch(api + path, {
        method,
        headers: requestHeaders(token, body),
        ...(body === undefined ? {} : { body }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    const response = await (method === "GET" ? readSourceResponse(request) : request()).catch(
      () => {
        throw new Error("Source transport failed");
      },
    );
    if (!response.ok) throw new SourceReadError(response.status, path);
    return response.json().catch(() => {
      throw new Error("Invalid Source JSON response");
    });
  }

  async #mint() {
    const raw = sourceObject(await this.#request("mint"));
    const expiresAt = tokenExpiry(raw);

    const now = Date.now();
    const { actions, repos } = raw;
    if (
      typeof raw.token !== "string" ||
      !raw.token ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= now + 30_000 ||
      expiresAt > now + 65 * 60_000 ||
      invalidTokenScope(actions, repos, this.#actions, this.#picked)
    )
      throw new Error(
        "Source installation token does not match the selected repository, permissions or expiry",
      );
    return { token: raw.token, expiresAt };
  }

  async #credential() {
    const pending = (this.#token ??= this.#mint());
    try {
      const credential = await pending;
      if (credential.expiresAt > Date.now() + 30_000) return pending;
    } catch (error) {
      if (this.#token === pending) this.#token = undefined;
      throw error;
    }
    if (this.#token === pending) this.#token = this.#mint();
    return this.#token;
  }

  async #read(operation: Read) {
    if (this.#publicPreview) return this.#request(operation);
    const request = (token: string) => this.#request(operation, token);
    const credential = await this.#credential();
    try {
      return await request(credential.token);
    } catch (error) {
      if (!(error instanceof SourceReadError) || error.status !== 401) throw error;
      if ((await this.#token) === credential) this.#token = undefined;
      return request((await this.#credential()).token);
    }
  }

  async pilotProposal(input: PilotInput, readRefs: () => Promise<ReadonlyMap<string, string>>) {
    verifyPilotWrite(input, this.#canPropose);

    const { token } = await this.#credential();
    const repo = "repos/" + this.#repository;
    const call = (path: string, method: "GET" | "POST" | "PUT", body?: string | ArrayBuffer) =>
      this.#exchange(repo + path, method, token, body);
    const meta = sourceObject(await call("", "GET"));
    if (
      meta.id !== pilotRepositoryId ||
      meta.visibility !== "private" ||
      meta.defaultBranch !== "main"
    )
      throw new Error("Source proposal requires the exact configured repository");
    const branch = "release/next";
    const ref = "refs/heads/" + branch;
    const list = async () => {
      const page = sourceObject(
        await call("/pulls?state=open&head=" + encodeURIComponent(branch), "GET"),
      );
      if (!Array.isArray(page.items) || page.items.length > 1 || page.next !== null)
        throw new Error("Source proposal history is ambiguous");
      if (!page.items.length) return null;
      const number = sourceNumber(sourceObject(page.items[0]).number);
      const pr = sourceObject(await call("/pulls/" + number, "GET"));
      return verifyPilotPull(pr, number, this.#repository, branch, input);
    };
    const verifyRefs = async () => {
      const refs = await readRefs();
      const head = refs.get(ref);
      if (refs.get("refs/heads/main") !== input.source || (head && head !== input.head))
        throw new Error("Source main or proposal branch conflicts with the expected plan");
      return head;
    };
    if (!(await verifyRefs())) {
      if (await list()) throw new Error("Existing Source proposal has no matching remote branch");
      const uploadPilotPack = async () => {
        const upload = sourceObject(await call("/git/uploads", "POST", "{}"));
        if (
          typeof upload.id !== "string" ||
          !/^[a-zA-Z0-9_-]+$/u.test(upload.id) ||
          typeof upload.partBytes !== "number" ||
          input.pack.byteLength > upload.partBytes
        )
          throw new Error("Source rejected the bounded pilot pack");
        const path = "/git/uploads/" + upload.id;
        await call(path + "/parts/1", "PUT", input.pack);
        await call(
          path + "/finish",
          "POST",
          JSON.stringify({
            parts: 1,
            updates: [{ ref, old: null, new: input.head }],
          }),
        );
        if (!(await verifyRefs()))
          throw new Error("Source proposal branch creation was not confirmed");
      };
      await uploadPilotPack();
    }
    const existing = await list();
    if (existing) return { ...existing, branch, head: input.head, created: false };
    if (!(await verifyRefs())) throw new Error("Source proposal branch disappeared");
    const savePilotDraft = async () => {
      const created = sourceObject(
        await call(
          "/pulls",
          "POST",
          JSON.stringify({
            base: "main",
            head: branch,
            title: input.title,
            body: input.notes,
            draft: true,
          }),
        ),
      );
      const number = sourceNumber(created.number);
      const saved = await list();
      if (saved?.number !== number || !saved.draft || !(await verifyRefs()))
        throw new Error("Source proposal creation was not confirmed");
      return { number, branch, head: input.head, draft: true, created: true };
    };
    return savePilotDraft();
  }

  async selfLandingEvidence(path: string) {
    if (!this.#publicPreview || !sourceLandingPath(path))
      throw new Error("Expected public Source landing evidence");
    return this.#exchange("repos/" + this.#repository + path, "GET", undefined);
  }

  async openSelfProposal(): Promise<(Record<string, unknown> & { number: number }) | null> {
    if (!this.#publicPreview)
      throw new Error("Expected the public Source self-consumer repository");
    const route = "repos/" + this.#repository + "/pulls";
    const page = sourceObject(
      await this.#exchange(route + "?state=open&head=release%2Fnext", "GET", undefined),
    );
    if (!Array.isArray(page.items) || page.items.length > 1 || page.next !== null)
      throw new Error("Source proposal history is ambiguous");
    if (page.items.length === 0) return null;
    return this.selfProposal(sourceNumber(sourceObject(page.items[0]).number));
  }

  async selfProposal(
    number: number,
    justCreated = false,
  ): Promise<Record<string, unknown> & { number: number }> {
    if (!this.#publicPreview)
      throw new Error("Expected the public Source self-consumer repository");
    const route = "repos/" + this.#repository + "/pulls/" + sourceNumber(number);
    for (let attempt = 0; ; attempt++) {
      try {
        const pull = sourceObject(await this.#exchange(route, "GET", undefined));
        if (pull.number !== number)
          throw new Error("Source proposal response has a different number");
        return { ...pull, number };
      } catch (error) {
        if (
          !justCreated ||
          attempt >= 3 ||
          !(error instanceof SourceReadError) ||
          error.status !== 404
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
      }
    }
  }

  async pilotCommitTree(head: string) {
    if (!this.#canPropose || !/^[0-9a-f]{40}$/u.test(head))
      throw new Error("Expected an exact commit in the approved Source pilot");
    const commit = sourceObject(await this.#read({ kind: "pilot-commit", head }));
    if (
      commit.sha !== head ||
      typeof commit.tree !== "string" ||
      !/^[0-9a-f]{40}$/u.test(commit.tree)
    )
      throw new Error("Source pilot commit detail did not verify the exact PR head tree");
    return commit.tree;
  }

  async selfCommitTree(head: string) {
    return checkedCommitTree(await this.#selfCommitResponse(head), head).tree;
  }

  async selfCommit(head: string) {
    return sourceCommit(await this.#selfCommitResponse(head), head);
  }

  async #selfCommitResponse(head: string) {
    if (!this.#publicPreview || !isFullGitObjectId(head))
      throw new Error("Expected an exact commit in the public Source self-consumer repository");
    const route = "repos/" + this.#repository + "/commits/" + head;
    return this.#exchange(route, "GET", undefined);
  }

  async pull(number: number) {
    return mergedPull(await this.#read({ kind: "pull", number: sourceNumber(number) }), number);
  }

  async release(tag: string) {
    if (typeof tag !== "string" || !stableTag.test(tag))
      throw new Error("Expected a stable Source release tag");
    try {
      return sourceRelease(await this.#read({ kind: "release", tag }), tag);
    } catch (error) {
      if (error instanceof SourceReadError && error.status === 404) return null;
      throw error;
    }
  }
}

export function sourceRelease(data: unknown, tag: string) {
  const raw = sourceObject(data);
  if (
    raw.tag !== tag ||
    !isFullGitObjectId(raw.targetOid) ||
    typeof raw.name !== "string" ||
    typeof raw.body !== "string" ||
    typeof raw.draft !== "boolean" ||
    typeof raw.prerelease !== "boolean" ||
    !Array.isArray(raw.files)
  )
    throw new Error("Invalid Source release response");
  return {
    tag,
    target: raw.targetOid,
    name: raw.name,
    body: raw.body,
    draft: raw.draft,
    prerelease: raw.prerelease,
    fileCount: raw.files.length,
  };
}
function mergeDetails(pull: Record<string, unknown>, expected: number) {
  if (
    typeof pull.mergedBy !== "string" ||
    !pull.mergedBy ||
    typeof pull.mergedAt !== "number" ||
    !Number.isSafeInteger(pull.mergedAt) ||
    pull.mergedAt < 1
  )
    throw new Error("Missing or unsupported merged Source pull request #" + expected);
  return pull.mergedBy;
}
function pickedRepositories(repository: string, pilot: SourceReaderOptions["disposablePilot"]) {
  // A picked installation can be shared. Only accept an independently
  // approved, exact same-owner set. Routes stay bound to the single target.
  const picked = pilot?.pickedRepositories?.split(",") ?? [repository];
  const owner = repository.split("/")[0] + "/";
  if (
    picked.length > 500 ||
    !picked.includes(repository) ||
    !picked.every((name) => name.startsWith(owner) && repoName(name) === name) ||
    new Set(picked.map((name) => name.toLowerCase())).size !== picked.length
  )
    throw new Error("Invalid protected Source picked repository list");
  return Object.freeze(picked);
}
function tokenExpiry(raw: Record<string, unknown>) {
  const expiresAt =
    typeof raw.expiresAt === "number"
      ? raw.expiresAt
      : typeof raw.expiresAt === "string"
        ? Date.parse(raw.expiresAt)
        : NaN;
  return expiresAt;
}
function invalidTokenScope(
  actions: unknown,
  repos: unknown,
  expectedActions: readonly string[],
  picked: readonly string[],
) {
  return (
    !Array.isArray(actions) ||
    actions.length !== expectedActions.length ||
    !expectedActions.every((action) => actions.includes(action)) ||
    !Array.isArray(repos) ||
    repos.length !== picked.length ||
    !picked.every((name) => repos.includes(name))
  );
}
function requestHeaders(token: string | undefined, body: string | ArrayBuffer | undefined) {
  return {
    ...(token ? { authorization: "Bearer " + token } : {}),
    accept: "application/json",
    ...(body === undefined
      ? {}
      : {
          "content-type":
            typeof body === "string" ? "application/json" : "application/octet-stream",
        }),
  };
}
function readPath(operation: Read, canPropose: boolean, repo: string) {
  let path: string;
  if (operation.kind === "pilot-commit" && canPropose && /^[0-9a-f]{40}$/u.test(operation.head)) {
    path = repo + "commits/" + operation.head;
  } else if (operation.kind === "pull") {
    path = repo + "pulls/" + sourceNumber(operation.number);
  } else if (
    operation.kind === "release" &&
    typeof operation.tag === "string" &&
    stableTag.test(operation.tag)
  ) {
    path = repo + "releases/tags/" + operation.tag;
  } else {
    throw new Error("Source request is outside the read-only allowlist");
  }
  return path;
}
type PilotInput = { source: string; head: string; title: string; notes: string; pack: ArrayBuffer };
function verifyPilotWrite(input: PilotInput, canPropose: boolean) {
  if (
    !canPropose ||
    !isFullGitObjectId(input.source) ||
    !isFullGitObjectId(input.head) ||
    input.source.length !== input.head.length ||
    input.pack.byteLength > 1024 * 1024 ||
    !/^chore\(release\): prepare v[0-9]+\.[0-9]+\.[0-9]+$/u.test(input.title)
  )
    throw new Error("Source disposable proposal writes disabled");
}
function pilotContentDiffers(pr: Record<string, unknown>, input: PilotInput) {
  return (
    pr.baseSha !== input.source ||
    pr.headSha !== input.head ||
    pr.title !== input.title ||
    pr.body !== input.notes
  );
}
function verifyPilotPull(
  pr: Record<string, unknown>,
  number: number,
  repository: string,
  branch: string,
  input: PilotInput,
) {
  if (
    pr.number !== number ||
    pr.state !== "open" ||
    typeof pr.draft !== "boolean" ||
    pr.author !== "rolling-release[app]" ||
    pr.headRepo !== repository ||
    pr.base !== "main" ||
    pr.head !== branch ||
    pilotContentDiffers(pr, input)
  )
    throw new Error("Source proposal evidence conflicts with the expected plan");
  return { number, draft: pr.draft };
}
function pullIdentity(pull: Record<string, unknown>, expected: number) {
  if (
    pull.number !== expected ||
    pull.state !== "merged" ||
    pull.base !== "main" ||
    !isFullGitObjectId(pull.baseSha) ||
    !isFullGitObjectId(pull.headSha) ||
    !isFullGitObjectId(pull.mergeCommitSha)
  )
    throw new Error("Missing or unsupported merged Source pull request #" + expected);
  return { parent: pull.baseSha, head: pull.headSha, landing: pull.mergeCommitSha };
}
function pilotAccess(repository: string, install: string, options: SourceReaderOptions) {
  const pilot = options.disposablePilot;
  if (pilot && (pilot.repository !== repository || pilot.installation !== install))
    throw new Error(
      "Source disposable pilot does not match the approved repository and installation",
    );
  const canPropose = Boolean(
    pilot && repository === pilotRepository && install === pilotInstallation,
  );
  return { pilot, canPropose };
}
