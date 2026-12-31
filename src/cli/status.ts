import { isFullGitObjectId } from "../domain/git/object-id.ts";

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}
function oid(value: unknown) {
  return isFullGitObjectId(value) ? value : null;
}
function digest(value: unknown) {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/u.test(value) ? value : null;
}
function token(value: unknown, allowed: readonly string[]) {
  return typeof value === "string" && allowed.includes(value) ? value : null;
}
const stages = ["doctor", "plan", "propose", "publish", "image", "migrate"];
const outcomes = [
  "planned",
  "no-release",
  "ok",
  "blocked",
  "pending",
  "proposed",
  "published",
  "archive-built",
  "image-uploaded",
  "image-verified",
  "ready",
  "retired",
];
type Report = Record<string, unknown>;
function outcome(report: Report, exitCode: number) {
  const first: unknown = Array.isArray(report.blockers) ? report.blockers[0] : undefined;
  const blocker = fields(first);
  const raw = typeof first === "string" ? first : blocker.code;
  const result = token(report.status, outcomes) ?? (exitCode === 0 ? "ok" : "blocked");
  const code =
    typeof raw === "string" && /^[A-Z][A-Z0-9_]{1,70}$/u.test(raw)
      ? raw
      : exitCode === 0
        ? null
        : "INPUT_OR_RUNTIME_ERROR";
  const retryable =
    blocker.retryable === true || (blocker.retryable === undefined && code === "FORGE_UNAVAILABLE");
  return { blocker, result, code, retryable };
}
function pullRequests(report: Report) {
  const changes = Array.isArray(report.changes) ? report.changes : [];
  const pulls = changes
    .map((item: unknown) => fields(item).pullRequest)
    .filter((n): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0);
  return [...new Set(pulls)].toSorted((a, b) => a - b);
}
function safeAction({ retryable, code, result }: ReturnType<typeof outcome>) {
  if (retryable) return "Retry with the same immutable inputs after checking provider state.";
  if (code) return "Resolve the blocker and revalidate evidence before any write.";
  if (result === "pending") return "Wait for the current review or landing.";
  if (result === "proposed") return "Review the exact head before manual merge.";
  return "No automatic follow-up.";
}
function publication(report: Report, blocker: Report) {
  const archive = fields(report.archive);
  const tag = fields(report.tag ?? fields(blocker.details).tag);
  const verified =
    isFullGitObjectId(tag.commitSha) &&
    (report.status === "published" || fields(blocker.details).tag !== undefined);
  return { archive, tag, verified };
}
function planIdentity(report: Report) {
  const proposal = fields(report.proposal);
  const manifest = fields(report.manifest);
  const plan = fields(manifest.plan);
  const base = fields(report.baseline ?? proposal.baseline ?? plan.baseline);
  return {
    manifest,
    proposal,
    base,
    identity: {
      planId: digest(
        report.command === "plan" ? report.digest : (proposal.planDigest ?? plan.digest),
      ),
      source: oid(report.source ?? proposal.source ?? manifest.source),
      base: oid(base.commitSha),
    },
  };
}
/** Public projection only. Never serialize exceptions, provider detail, paths, notes or raw input. */
export function operatorStatus(command: string, value: unknown, exitCode: number) {
  const report = fields(value);
  const { manifest, proposal, base, identity } = planIdentity(report);
  const status = outcome(report, exitCode);
  const { blocker, result, code, retryable } = status;
  const { archive, tag, verified } = publication(report, blocker);
  const name = tag.tag ?? archive.tag ?? base.reference;
  const action = token(report.action, ["created", "existing"]);
  return {
    schema: 1,
    stage: token(command, stages) ?? "cli",
    result,
    exitCode,
    code,
    retryable,
    safeAction: safeAction(status),
    action,
    ...identity,
    pullRequests: pullRequests(report),
    proposalId: digest(proposal.id),
    tag: typeof name === "string" && /^v\d+\.\d+\.\d+$/u.test(name) ? name : null,
    target: oid(tag.commitSha ?? archive.targetOid),
    imageDigest: command === "image" ? digest(manifest.digest) : null,
    verifiedTag: command === "publish" && verified,
  };
}
