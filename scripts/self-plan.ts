import { readFileSync } from "node:fs";

function validIdentity(source: string, digest: unknown): boolean {
  return (
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(source) &&
    typeof digest === "string" &&
    /^sha256:[a-f0-9]{64}$/u.test(digest)
  );
}

function verifiedResult(raw: unknown, expected: string): unknown {
  if (!raw || typeof raw !== "object") throw new Error("Missing plan result");
  const plan: Record<string, unknown> = Object.fromEntries(Object.entries(raw));
  if (
    plan.schema !== 1 ||
    plan.stage !== "plan" ||
    plan.source !== expected ||
    plan.exitCode !== 0 ||
    plan.code !== null ||
    !validIdentity(expected, plan.planId)
  )
    throw new Error("Expected a successful plan for the exact protected checkout");
  return plan.result;
}

export function selfPlan(raw: unknown, expected: string, mode: string): void {
  if (mode !== "preview" && mode !== "push") throw new Error("Unsupported release operation");
  const result = verifiedResult(raw, expected);
  if (result === "no-release") return;
  if (result !== "planned") throw new Error("Resolve pending or blocked release evidence");
  if (mode !== "preview")
    throw new Error("Proposal required. Hosted V2 proposal writes are unqualified (#285).");
}

if (import.meta.main) {
  const raw: unknown = JSON.parse(readFileSync(0, "utf8"));
  selfPlan(raw, process.argv[2] ?? "", process.argv[3] ?? "");
}
