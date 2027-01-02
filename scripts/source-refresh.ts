import { sourceTarget } from "./source-target.mjs";
type Target = ReturnType<typeof sourceTarget>;
type Draft = { source: string; head: string; title: string; body: string };
type Row = Record<string, unknown>;
export type Checkpoint = Draft & { number: number; tree: string; digest: string };
type Snapshot = { pull: Row; main: string; ref: string };
type Guard = {
  read: () => Promise<Snapshot>;
  verify: (proposal: Checkpoint) => Promise<boolean>;
  // Verify the provider revision trail before and after the edit.
  prepare: (before: Snapshot) => Promise<null | ((body: string) => Promise<void>)>;
  push: (lease: string, refspec: string) => Promise<void>;
};
function requireExact(ok: boolean): asserts ok {
  if (!ok) throw Error("Source draft changed or conditional refresh unavailable");
}
function matches(s: Snapshot, n: number, d: Draft, target: Target) {
  return (
    s.main === d.source &&
    s.ref === d.head &&
    s.pull.number === n &&
    s.pull.autoMerge === null &&
    s.pull.mergeQueue === null &&
    s.pull.locked === false &&
    exactDraft(s.pull, d, target)
  );
}
const ref = "refs/heads/release/next";
export async function refreshDraft(
  old: Checkpoint,
  next: Checkpoint,
  port: Guard,
  target = sourceTarget(),
) {
  requireExact(
    old.number === next.number && old.title === next.title && old.source !== next.source,
  );
  for (const entry of [old, next]) {
    requireExact([entry.source, entry.head, entry.tree].every((v) => /^[a-f0-9]{40}$/u.test(v)));
    requireExact(await port.verify(entry));
  }
  const before = await port.read();
  const exact = (s: Snapshot, d: Draft) => matches(s, old.number, d, target);
  if (exact(before, next)) return "existing";
  const prior = { ...old, source: next.source };
  const staged = { ...prior, head: next.head };
  requireExact(exact(before, prior) || exact(before, staged));
  const edit = await port.prepare(before);
  requireExact(edit !== null);
  if (exact(before, prior)) {
    requireExact(exact(await port.read(), prior));
    try {
      await port.push("--force-with-lease=" + ref + ":" + old.head, next.head + ":" + ref);
    } catch {
      requireExact(exact(await port.read(), staged));
    }
  }
  requireExact(exact(await port.read(), staged));
  try {
    await edit(next.body);
  } catch {
    requireExact(exact(await port.read(), next));
  }
  requireExact(exact(await port.read(), next));
  return "refreshed";
}

export function exactDraft(p: Row, d: Draft, target: Target) {
  return (
    p.author === "rolling-release[app]" &&
    p.state === "open" &&
    p.draft === true &&
    p.headRepo === target.repo &&
    p.head === "release/next" &&
    p.base === "main" &&
    p.headSha === d.head &&
    p.baseSha === d.source &&
    p.title === d.title &&
    p.body === d.body
  );
}
