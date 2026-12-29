import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readReleaseConfig } from "../controller/config.ts";
import { boundary, verifyGeneratedTree, verifyLandingTree } from "../controller/cycle.ts";
import { ancestor, git } from "../controller/local.ts";
import { sha } from "../controller/remote.ts";
import { gitEnvironment } from "../git.ts";
import { planSource, sourceBlocker, sourceChanges } from "./preview.ts";
import { pilotRepository, selfRepository, type SourceReader, sourceNumber } from "./remote.ts";

type Reader = Pick<SourceReader, "repository" | "pull" | "release"> &
  Partial<Pick<SourceReader, "selfCommit" | "selfCommitTree" | "pilotCommitTree">>;
type ExpectedLandingTag = { tag: string; landing: string };
const stable = /^refs\/tags\/v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

function readRefs(raw: string) {
  const refs = new Map<string, string>();
  for (const line of raw.split("\n").filter(Boolean)) {
    const [oid, ref] = line.split("\t");
    if (!ref || refs.has(ref)) throw new Error("Invalid or ambiguous Source Git refs");
    refs.set(ref, sha(oid));
  }
  return refs;
}

/** Check that local Git's boundary inputs match the canonical Source remote. */
export async function sourceRefs(
  root: string,
  remote: Pick<Reader, "repository">,
  checkTags = true,
  protectedOrigin?: string,
  expectedTag?: ExpectedLandingTag,
) {
  const canonical = "https://source.tanstack.com/@" + remote.repository + ".git";
  const url = (await git(root, "remote", "get-url", "--all", "origin")).trim();
  if (url !== canonical && url !== protectedOrigin)
    throw new Error("Source requires the exact repository as Git origin");
  const env = gitEnvironment();
  const { stdout } = await promisify(execFile)(
    "git",
    [
      "-C",
      root,
      "-c",
      "http.followRedirects=false",
      "ls-remote",
      "--heads",
      "--tags",
      protectedOrigin ? "origin" : url,
    ],
    { encoding: "utf8", env, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
  ).catch(() => {
    throw new Error("Cannot read Source Git refs");
  });
  const refs = readRefs(stdout);
  if (!checkTags) return refs;
  const local = readRefs(
    await git(root, "for-each-ref", "--format=%(objectname)%09%(refname)", "refs/tags"),
  );
  verifySourceTags(local, refs, expectedTag);
  return refs;
}

/** The release tag may be newer than the checkout's tag snapshot. Every
 * baseline tag and any locally present release tag must still match exactly. */
export function verifySourceTags(
  local: ReadonlyMap<string, string>,
  remote: ReadonlyMap<string, string>,
  expectedTag?: ExpectedLandingTag,
) {
  const names = new Set([...local.keys(), ...remote.keys()]);

  for (const name of names) {
    if (!stable.test(name)) continue;
    const localObject = local.get(name);
    const remoteObject = remote.get(name);
    if (localObject === remoteObject) continue;
    if (expectedRemoteTag(name, remote, expectedTag, localObject, remoteObject)) continue;

    throw new Error("Local and Source stable tags differ at " + name);
  }
}

export function sourcePullNumbers(input: string): number[] {
  const numbers = input ? input.split(",").map(sourceNumber) : [];
  if (numbers.length > 1000 || new Set(numbers).size !== numbers.length)
    throw new Error("Duplicated or oversized Source pull request list");
  return numbers;
}

export async function planFromSource(
  root: string,
  remote: Reader,
  producer: string,
  source: string,
  numbers: readonly number[],
) {
  const config = await readReleaseConfig(root, source);
  const { baseline, previousVersion } = await boundary(root, source, config.startSha);
  const ids = sourcePullNumbers(numbers.join(","));
  const pulls = [];
  for (const number of ids) {
    const pull = await remote.pull(number);
    pulls.push({ ...pull, repository: remote.repository, state: "merged", base: "main" });
  }
  const headTree =
    remote.repository === selfRepository
      ? remote.selfCommitTree?.bind(remote)
      : remote.repository === pilotRepository
        ? remote.pilotCommitTree?.bind(remote)
        : undefined;
  const changes = await sourceChanges({
    root,
    repository: remote.repository,
    baseline,
    source,
    rows: pulls,
    readSquashedHeadTree: headTree,
    readNativeSourceHead:
      remote.repository === selfRepository ? remote.selfCommit?.bind(remote) : undefined,
  });
  return planSource({
    root,
    repository: remote.repository,
    producer,
    source,
    baseline,
    previousVersion,
    changes,
    config,
    provider: "source",
  });
}

async function matchesLanding(
  root: string,
  remote: Reader,
  pull: Awaited<ReturnType<Reader["pull"]>>,
) {
  // A deleted squash head may remain visible only through Source commit detail.
  // Local objects take precedence and two-parent merges always require them.
  if (remote.repository === pilotRepository && remote.pilotCommitTree) {
    const present = await git(root, "cat-file", "-e", pull.head + "^{commit}").then(
      () => true,
      () => false,
    );
    if (!present) {
      const parents = (await git(root, "show", "-s", "--format=%P", pull.landing)).trim();
      return (
        parents === pull.parent &&
        (await remote.pilotCommitTree(pull.head)) ===
          (await git(root, "rev-parse", pull.landing + "^{tree}")).trim()
      );
    }
  }
  return verifyLandingTree(root, pull.landing, pull.head, pull.parent);
}

export async function verifySourceLanding(
  root: string,
  remote: Reader,
  refs: ReadonlyMap<string, string>,
  input: {
    producer: string;
    proposal: number;
    landing: string;
    bot: string;
    numbers: readonly number[];
  },
) {
  const pull = await remote.pull(input.proposal);
  const main = sha(refs.get("refs/heads/main"));
  await verifyLandingIdentity(root, remote, pull, main, input);

  const plan = await planFromSource(root, remote, input.producer, pull.parent, input.numbers);
  if (
    plan.kind !== "release" ||
    pull.title !== "chore(release): prepare v" + plan.review.version ||
    pull.body !== plan.review.markdown
  )
    throw new Error("Source proposal text differs from the deterministic release plan");
  await verifyGeneratedTree(root, pull.parent, pull.landing, plan.files);

  const inspectTag = () => {
    const tag = "v" + plan.review.version;
    const ref = "refs/tags/" + tag;
    const target = refs.get(ref + "^{}") ?? refs.get(ref);
    if (target !== undefined && target !== pull.landing)
      throw new Error("Source stable tag conflicts with the exact landing");
    return { tag, target };
  };
  const { tag, target } = inspectTag();

  const release = await remote.release(tag);
  const matchesNotes = () => {
    const notes = plan.review.markdown;
    const ociNotes = release?.body.slice(notes.length);
    const matchingNotes =
      release?.body === notes ||
      (plan.review.publishImage !== false &&
        release?.body.startsWith(notes) &&
        /^\nOCI image: [a-z0-9.-]+(?::\d+)?\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}\n$/u.test(
          ociNotes ?? "",
        ));
    return matchingNotes;
  };
  const matchingNotes = matchesNotes();

  const verifyRelease = () => {
    if (
      release &&
      (!target ||
        release.target !== pull.landing ||
        release.name !== tag ||
        release.prerelease ||
        !matchingNotes ||
        release.fileCount !== 0)
    )
      throw new Error("Source release conflicts with the reviewed landing or output");
  };
  verifyRelease();

  return {
    kind: "landing-inspection",
    writes: false,
    blocker: sourceBlocker,
    proposal: input.proposal,
    mergedBy: pull.mergedBy,
    head: pull.head,
    branch: pull.headRef,
    landing: pull.landing,
    tag: target ? "matching" : "missing",
    release: release ? (release.draft ? "matching-draft" : "matching-published") : "not-visible",
    image: plan.review.publishImage === false ? "disabled" : "unverified",
    review: plan.review,
  };
}

/** Fetch only the native detail's immutable head, without updating local refs. */
export async function fetchSourceHead(root: string, head: string) {
  try {
    await git(root, "cat-file", "-e", sha(head) + "^{commit}");
  } catch {
    await git(
      root,
      "-c",
      "http.followRedirects=false",
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--refmap=",
      "origin",
      sha(head),
    ).catch(() => {
      throw new Error("Source does not serve the exact PR head " + head);
    });
    await git(root, "cat-file", "-e", head + "^{commit}");
  }
}

export async function sourceCheckoutOrigin(root: string, repository: string) {
  // Source may provision a distinct internal Git host. Use only the native
  // checkout's single, credential-free origin for this repository.
  const origin = (await git(root, "remote", "get-url", "--all", "origin")).trim();
  const push = (await git(root, "remote", "get-url", "--push", "--all", "origin")).trim();
  const url = URL.parse(origin);
  if (
    !url ||
    origin !== push ||
    !/^https?:\/\/[a-z0-9.-]+(?::[0-9]+)?\//iu.test(origin) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/@" + repository + ".git" ||
    origin !== url.origin + url.pathname
  )
    throw new Error("Source protected job requires the exact repository checkout origin");
  return origin;
}
function expectedRemoteTag(
  name: string,
  remote: ReadonlyMap<string, string>,
  expectedTag: ExpectedLandingTag | undefined,
  localObject: string | undefined,
  remoteObject: string | undefined,
) {
  const releaseRef = expectedTag && "refs/tags/" + expectedTag.tag;
  return (
    name === releaseRef &&
    localObject === undefined &&
    remoteObject &&
    (remote.get(name + "^{}") ?? remoteObject) === expectedTag?.landing
  );
}
async function verifyLandingIdentity(
  root: string,
  remote: Reader,
  pull: Awaited<ReturnType<Reader["pull"]>>,
  main: string,
  input: { bot: string; landing: string },
) {
  if (
    !/^[\w-]+\[app\]$/u.test(input.bot) ||
    pull.author !== input.bot ||
    !["release/next", "release/pilot-" + pull.parent].includes(pull.headRef) ||
    pull.headRepository !== remote.repository ||
    pull.landing !== sha(input.landing) ||
    !(await ancestor(root, pull.landing, main)) ||
    !(await matchesLanding(root, remote, pull))
  )
    throw new Error("Source proposal identity or exact landing does not match");
}
