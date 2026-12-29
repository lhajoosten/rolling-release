import { readSourceResponse } from "../../src/source/read.ts";
import { fetchSourceHead } from "../../src/source/lifecycle.ts";
import { git } from "../../src/controller/local.ts";
import { sourceRelease } from "../../src/source/remote.ts";
import { requireSourceMainRule } from "../../src/source/job-context.ts";
import { sourceRefs, sourceCheckoutOrigin } from "../../src/source/lifecycle.ts";
import { preparePilotCommit, pushNewSourceProposal } from "../../src/source/proposal.ts";
import { requirePublishedSourceBoundary } from "../../src/source/self-consumer.ts";

import { isLegacyProducer, producerAt } from "./consumer.mjs";
import {
  requireUnreviewedDraft,
  stableBody,
  stableDraft,
  stableTitle,
} from "./release-envelope.mjs";
const projects = new Map([
  ["lhajoosten/lint-gate", "0a40afb9-4aa3-4528-b69b-c4baccd57af0"],
  ["lhajoosten/upkeep-bot", "03ca10fc-3610-4ac7-8a2c-165105913f5a"],
]);
export const repository = process.env.TSS_REPO;
export const identity = projects.get(repository);
if (!identity) throw Error("Unsupported Source release repository");

const ref = "refs/heads/release/next";
const list = "/pulls?state=open&head=release%2Fnext";

export function checkJob(env, source) {
  const forge = env.TSS_FORGE_URL;
  if (
    !forge ||
    forge !== env.DRAFT_FORGE ||
    !/^https?:\/\/[a-z0-9.-]+(:\d+)?\/api\/v1\/?$/i.test(forge) ||
    new URL(forge).hostname.replace(/\.$/, "") === "source.tanstack.com" ||
    env.TSS_REPO !== repository ||
    !env.TANSTACK_SOURCE_JOB_ID ||
    env.TANSTACK_SOURCE_SHA !== source ||
    env.DRAFT_HEAD !== source ||
    env.DRAFT_TRUST !== "protected" ||
    env.DRAFT_REF !== "refs/heads/main" ||
    (env.DRAFT_EVENT !== "manual" && env.DRAFT_EVENT !== "push") ||
    !env.TSS_TOKEN ||
    env.ROLLING_RELEASE_SOURCE_APP_SECRET ||
    /^(tsi_|tsp_|tsk_|gfp_|gfa_)/.test(env.TSS_TOKEN)
  )
    throw Error("Expected the protected Source draft job");
  return forge.replace(/\/$/, "") + "/repos/" + repository;
}

function checkDraftIdentity(pr, head, title, body) {
  if (
    !Number.isSafeInteger(pr.number) ||
    pr.number < 1 ||
    pr.state !== "open" ||
    pr.draft !== true ||
    pr.author !== "tanstack-source" ||
    pr.headRepo !== repository ||
    pr.base !== "main" ||
    pr.head !== "release/next" ||
    pr.headSha !== head ||
    pr.title !== title ||
    pr.body !== body ||
    pr.autoMerge ||
    pr.mergeQueue
  ) {
    throw Error("Existing release proposal does not match the reviewed draft");
  }
  return pr.number;
}

export function checkDraft(pr, plan, head, title) {
  const number = checkDraftIdentity(
    pr,
    head,
    title,
    title === stableTitle ? stableBody : plan.review.markdown,
  );
  if (pr.baseSha !== plan.source) throw Error("Expected the current Source proposal base");
  return number;
}

export async function native(url, path, body) {
  const write = path === "/pulls" || path === "/releases";
  if (
    write !== Boolean(body) ||
    (!write &&
      !["", "/ci/rules", "/tag-rules"].includes(path) &&
      !/^\/releases\/tags\/v\d+\.\d+\.\d+$/.test(path))
  )
    throw Error("Invalid native route");
  const send = () =>
    fetch(url + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: {
        authorization: "Bearer " + process.env.TSS_TOKEN,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const response = await (write ? send() : readSourceResponse(send)).catch(() => {
    throw Error("Source job transport unavailable");
  });
  if (response.status === 404 && path.startsWith("/releases/tags/")) return null;
  if (!response.ok) throw Error("Protected Source request failed, HTTP " + response.status);
  return response.json();
}

async function openDraft(read) {
  const page = await read(list);
  if (!Array.isArray(page.items) || page.items.length > 1 || page.next !== null)
    throw Error("Ambiguous proposal history");
  if (!page.items.length) return null;
  return read("/pulls/" + page.items[0].number);
}

export async function buildHead(root, plan, title, previous) {
  const { source, files } = plan;
  const { head } = await preparePilotCommit({
    root,
    source,
    title,
    files,
    author: "Rolling Release CI",
    previous,
  });
  return head;
}

// A maintainer can advance the existing proposal without rewriting its history.
// Rebuild both trees. Never take generated content from a PR or execute its code.
export async function verifyRefresh(root, current, expected, plan, title, rebuild) {
  const value = async (...args) => (await git(root, ...args)).trim();
  await fetchSourceHead(root, current);
  const parents = (await value("show", "-s", "--format=%P", current)).split(" ");
  if (
    parents.length !== 2 ||
    parents[0] !== plan.source ||
    (await value("show", "-s", "--format=%B", current)) !== title ||
    (await value("rev-parse", current + "^{tree}")) !==
      (await value("rev-parse", expected + "^{tree}"))
  ) {
    throw Error("Refresh does not match the generated proposal");
  }
  await verifyPreviousDraft(root, parents[1], plan, rebuild);
}

async function verifyPreviousDraft(root, previous, plan, rebuild) {
  const value = async (...args) => (await git(root, ...args)).trim();
  await fetchSourceHead(root, previous);
  const base = await value("rev-parse", previous + "^1");
  if (base === plan.source) throw Error("Expected an earlier review base");
  const range = (await value("rev-list", "--first-parent", base + ".." + plan.source)).split("\n");
  if ((await value("rev-parse", range.at(-1) + "^1")) !== base)
    throw Error("Prior proposal base is outside the first-parent main history");
  const { changes } = JSON.parse(await value("show", previous + ":.rolling-release/review.json"));
  if (
    !Array.isArray(changes) ||
    changes.length > 1000 ||
    !changes.every((item) => Number.isSafeInteger(item.number) && item.number > 0)
  )
    throw Error("Invalid review history");
  const prior = await rebuild(
    base,
    changes.map((item) => item.number),
  );
  if (prior.kind !== "release" || prior.baseline !== plan.baseline)
    throw Error("Release boundary changed");
  const record = JSON.parse(prior.files.get(".rolling-release/review.json") ?? "{}");
  const priorTitle =
    record.proposal === stableDraft
      ? stableTitle
      : "chore(release): prepare v" + prior.review.version;
  const regenerated = await buildHead(root, prior, priorTitle);
  if (
    (await value("show", "-s", "--format=%B", previous)) !== priorTitle ||
    (await value("rev-parse", previous + "^{tree}")) !==
      (await value("rev-parse", regenerated + "^{tree}"))
  ) {
    throw Error("Earlier proposal differs from its verified release plan");
  }
  return base;
}

export async function propose(root, plan, read, rebuild) {
  const { source, review } = plan;
  const url = checkJob(process.env, source);
  const project = await native(url, "");
  if (
    project.id !== identity ||
    project.visibility !== "public" ||
    project.defaultBranch !== "main"
  )
    throw Error("Wrong draft target");
  if (plan.kind !== "release") return { kind: plan.kind, writes: false };
  await requireSourceMainRule({ read: (path) => native(url, path) }, true);
  if (
    review.provider !== "source" ||
    review.source !== source ||
    review.repository !== repository ||
    review.producer !== producerAt(root, source) ||
    isLegacyProducer(review.producer) ||
    !/^\d+\.\d+\.\d+$/.test(review.version)
  )
    throw Error("Invalid release record");
  const origin = await sourceCheckoutOrigin(root, repository);
  async function current() {
    if ((await sourceCheckoutOrigin(root, repository)) !== origin) throw Error("Checkout changed");
    const refs = await sourceRefs(root, { repository }, true, origin);
    if (refs.get("refs/heads/main") !== source) throw Error("Protected main moved");
    await requirePublishedSourceBoundary(root, source, refs, {
      release: async (tag) => sourceRelease(await read("/releases/tags/" + tag), tag),
    });
    return refs.get(ref);
  }
  return reconcileStableDraft(root, plan, read, rebuild, {
    current,
    push: (head, previous) => pushNewSourceProposal(root, head, previous),
    create: () =>
      native(url, "/pulls", {
        title: stableTitle,
        body: stableBody,
        base: "main",
        head: "release/next",
        draft: true,
      }),
  });
}

function checkStableRecord(plan) {
  if (JSON.parse(plan.files.get(".rolling-release/review.json") ?? "{}").proposal !== stableDraft)
    throw Error("Expected the versioned stable Source draft record");
}

async function assertRefreshAllowed(pr, read) {
  const [checks, activity] = await Promise.all([
    read("/pulls/" + pr.number + "/checks"),
    read("/issues/" + pr.number),
  ]);
  requireUnreviewedDraft(pr, checks, activity);
}

export async function reconcileStableDraft(root, plan, read, rebuild, { current, push, create }) {
  checkStableRecord(plan);
  const before = await current();
  const existing = await openDraft(read);
  let head = await buildHead(root, plan, stableTitle);
  let number;
  let refreshed = false;
  if (existing) {
    if (!before) throw Error("Existing Source release draft has no branch");
    if (existing.title !== stableTitle || existing.body !== stableBody)
      throw Error("Legacy Source release proposal requires maintainer completion or retirement");
    number = checkDraftIdentity(existing, before, stableTitle, stableBody);
    await fetchSourceHead(root, before);
    const parents = (await git(root, "show", "-s", "--format=%P", before)).trim().split(" ");
    if (parents[0] === plan.source) {
      if (before !== head) await verifyRefresh(root, before, head, plan, stableTitle, rebuild);
      head = before;
    } else {
      const previousBase = await verifyPreviousDraft(root, before, plan, rebuild);
      if (existing.baseSha !== previousBase && existing.baseSha !== plan.source)
        throw Error("Source draft base conflicts with the verified prior plan");
      head = await buildHead(root, plan, stableTitle, before);
      if ((await current()) !== before) throw Error("Source refs changed during refresh");
      const latest = await openDraft(read);
      if (
        !latest ||
        checkDraftIdentity(latest, before, stableTitle, stableBody) !== number ||
        latest.baseSha !== existing.baseSha
      )
        throw Error("Source draft changed during refresh");
      await assertRefreshAllowed(latest, read);
      if ((await current()) !== before) throw Error("Source refs changed before refresh");
      // receive-pack checks the previous branch OID. Source's required
      // head-bound approvals cover a concurrent ready or review transition.
      await push(head, before);
      refreshed = true;
    }
  } else {
    if (before && before !== head) throw Error("Release branch conflicts with the verified plan");
    if ((await current()) !== before || (await openDraft(read)))
      throw Error("Source refs or proposals changed during draft creation");
    if (!before) await push(head);
    if ((await current()) !== head || (await openDraft(read)))
      throw Error("Release branch changed during draft creation");
    number = (await create()).number;
    if (!Number.isSafeInteger(number) || number < 1)
      throw Error("Missing Source pull request number");
  }
  const confirmed = await read("/pulls/" + number);
  if (checkDraft(confirmed, plan, head, stableTitle) !== number || (await current()) !== head)
    throw Error("Draft readback failed");
  if (refreshed) await assertRefreshAllowed(confirmed, read);
  return { number, draft: true, head, version: plan.review.version, created: !existing };
}
