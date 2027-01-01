import type { ProposalBlockerCode } from "./model.ts";
import type { VersionScopeFailureKind } from "./errors.ts";

export type ProposalLineEndingKind = "lf" | "crlf" | "mixed" | "none";

const failureBlockers: Record<VersionScopeFailureKind, ProposalBlockerCode> = {
  "manifest-missing": "VERSION_MISSING",
  "version-divergent": "VERSION_DIVERGENT",
  "version-ambiguous": "VERSION_AMBIGUOUS",
  "layout-unsupported": "LAYOUT_UNSUPPORTED",
  "input-unsafe": "INPUT_UNSAFE",
};

export function proposalCodeForFailure(kind: VersionScopeFailureKind): ProposalBlockerCode {
  return failureBlockers[kind];
}

export function isSafeProposalPath(path: string): boolean {
  if (path.length === 0 || path.length > 512 || path.startsWith("/") || path.endsWith("/")) {
    return false;
  }
  if (/[\p{Cc}\p{Cf}\\]/u.test(path)) return false;
  return path.split("/").every((segment) => {
    if (segment === "" || segment === "." || segment === "..") return false;
    return segment.toLowerCase() !== ".git";
  });
}

export function observeLineEndings(content: string): ProposalLineEndingKind {
  let lf = 0;
  let crlf = 0;
  let cr = 0;
  for (let index = 0; index < content.length; index++) {
    const character = content[index];
    if (character === "\r" && content[index + 1] === "\n") {
      crlf += 1;
      index += 1;
    } else if (character === "\n") {
      lf += 1;
    } else if (character === "\r") {
      cr += 1;
    }
  }
  return lineEndingKind(lf, crlf, cr);
}

function lineEndingKind(lf: number, crlf: number, cr: number): ProposalLineEndingKind {
  if (lf + crlf + cr === 0) return "none";
  if (cr > 0 || (lf > 0 && crlf > 0)) return "mixed";
  return crlf > 0 ? "crlf" : "lf";
}

export function compareProposalPaths(left: string, right: string): -1 | 0 | 1 {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
