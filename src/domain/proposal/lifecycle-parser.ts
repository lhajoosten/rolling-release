import type { GitObjectFormat } from "../git/object-id.ts";
import { gitObjectFormat, isFullGitObjectId } from "../git/object-id.ts";
import { parseStableVersion } from "../release-plan/planner.ts";
import type { ImmutableProposalRecord, ProposalState, ProposalStream } from "./lifecycle.ts";
import type {
  ProposalFileChange,
  ProposalFileMode,
  ProposalInputFile,
  ProposalTreeEntry,
} from "./model.ts";

const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const sha256Pattern = /^[a-f0-9]{64}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  return value;
}

function text(value: unknown): string | null {
  return typeof value === "string" &&
    value.length <= 1_048_576 &&
    !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
    ? value
    : null;
}

function multilineText(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 1_048_576) return null;
  const withoutLineBreaks = value.replace(/[\r\n\u2028\u2029]/gu, "");
  return /[\p{Cc}\p{Zl}\p{Zp}]/u.test(withoutLineBreaks) ? null : value;
}

function oid(value: unknown, format?: GitObjectFormat): string | null {
  if (!isFullGitObjectId(value)) return null;
  return format === undefined || gitObjectFormat(value) === format ? value : null;
}

function digest(value: unknown): string | null {
  return typeof value === "string" && digestPattern.test(value) ? value : null;
}

function sha256(value: unknown): string | null {
  return typeof value === "string" && sha256Pattern.test(value) ? value : null;
}

function path(value: unknown): string | null {
  const parsed = text(value);
  if (parsed === null || parsed.startsWith("/") || parsed.endsWith("/")) return null;
  return parsed.split("/").some((part) => part === "" || part === "." || part === "..")
    ? null
    : parsed;
}

function isStream(value: unknown): value is ProposalStream {
  return value === "release/next";
}

function isState(value: unknown): value is ProposalState {
  return value === "open" || value === "ready" || value === "closed" || value === "merged";
}

function isObjectFormat(value: unknown): value is GitObjectFormat {
  return value === "sha1" || value === "sha256";
}

function isMode(value: unknown): value is ProposalFileMode {
  return value === "regular" || value === "executable" || value === "symlink";
}

function isInputEnding(value: unknown): value is ProposalFileChange["lineEndings"]["input"] {
  return (
    value === null || value === "lf" || value === "crlf" || value === "mixed" || value === "none"
  );
}

function isOutputEnding(value: unknown): value is ProposalFileChange["lineEndings"]["output"] {
  return value === "lf" || value === "crlf" || value === "mixed" || value === "none";
}

function isBaselineKind(value: unknown): value is "stable-tag" | "start-sha" {
  return value === "stable-tag" || value === "start-sha";
}

function parseBaseline(value: unknown): ImmutableProposalRecord["baseline"] | null {
  const data = record(value);
  if (data === null || !isBaselineKind(data.kind)) return null;
  const reference = text(data.reference);
  const commitSha = oid(data.commitSha);
  const version = data.version === null ? null : text(data.version);
  if (reference === null || commitSha === null) return null;
  if (data.kind === "stable-tag") {
    if (version === null || parseStableVersion(version) === null) return null;
  } else if (version !== null) return null;
  return { kind: data.kind, reference, commitSha, version };
}

function parseInputFile(value: unknown): ProposalInputFile | null {
  const data = record(value);
  if (data === null) return null;
  const filePath = path(data.path);
  const fileOid = oid(data.oid);
  const hash = sha256(data.sha256);
  if (filePath === null || fileOid === null || hash === null) return null;
  return { path: filePath, oid: fileOid, sha256: hash };
}

function parseTreeEntry(value: unknown): ProposalTreeEntry | null {
  const data = record(value);
  if (data === null || !isMode(data.mode)) return null;
  const filePath = path(data.path);
  const fileOid = oid(data.oid);
  if (filePath === null || fileOid === null) return null;
  return { path: filePath, mode: data.mode, oid: fileOid };
}

function fileInput(data: Record<string, unknown>) {
  const inputOid = data.inputOid === null ? null : oid(data.inputOid);
  const inputSha256 = data.inputSha256 === null ? null : sha256(data.inputSha256);
  if (
    (data.inputOid !== null && inputOid === null) ||
    (data.inputSha256 !== null && inputSha256 === null)
  )
    return null;
  return { inputOid, inputSha256 };
}

function parseFileChange(value: unknown): ProposalFileChange | null {
  const data = record(value);
  if (data === null || !isMode(data.mode)) return null;
  const filePath = path(data.path);
  const input = fileInput(data);
  if (!input) return null;
  const outputOid = oid(data.outputOid);
  const outputHash = sha256(data.outputSha256);
  const endings = record(data.lineEndings);
  if (endings === null) return null;
  const inputEnding = endings.input;
  const outputEnding = endings.output;
  if (
    filePath === null ||
    outputOid === null ||
    outputHash === null ||
    !isInputEnding(inputEnding) ||
    !isOutputEnding(outputEnding)
  )
    return null;
  return {
    path: filePath,
    mode: data.mode,
    ...input,
    outputOid,
    outputSha256: outputHash,
    lineEndings: { input: inputEnding, output: outputEnding },
  };
}

type ProposalIdentity = Omit<ImmutableProposalRecord, "files" | "inputs" | "treeEntries">;

function proposalGit(data: Record<string, unknown>) {
  const { objectFormat } = data;
  if (!isObjectFormat(objectFormat)) return null;
  const head = oid(data.head, objectFormat);
  const tree = oid(data.tree, objectFormat);
  const source = oid(data.source, objectFormat);
  const producer = oid(data.producer, objectFormat);
  if (head === null || tree === null || source === null || producer === null) return null;
  return { head, tree, source, producer, objectFormat };
}

function proposalContent(data: Record<string, unknown>) {
  const version = text(data.version);
  const title = text(data.title);
  const body = multilineText(data.body);
  const configDigest = digest(data.configDigest);
  const planDigest = digest(data.planDigest);
  const manifestDigest = digest(data.manifestDigest);
  if (
    version === null ||
    parseStableVersion(version) === null ||
    title !== "chore(release): v" + version ||
    body === null ||
    !configDigest ||
    !planDigest ||
    !manifestDigest
  )
    return null;
  return { version, title, body, configDigest, planDigest, manifestDigest };
}

function parseProposalIdentity(data: Record<string, unknown>): ProposalIdentity | null {
  const { schema, stream, state } = data;
  if (schema !== 1 || !isStream(stream) || !isState(state)) return null;
  const id = digest(data.id);
  const repository = text(data.repository);
  const baseline = parseBaseline(data.baseline);
  if (!id || repository === null || !repositoryPattern.test(repository) || !baseline) return null;
  const git = proposalGit(data);
  const content = proposalContent(data);
  if (!git || !content) return null;
  return {
    schema,
    id,
    repository,
    stream,
    baseline,
    source: git.source,
    producer: git.producer,
    configDigest: content.configDigest,
    planDigest: content.planDigest,
    version: content.version,
    head: git.head,
    tree: git.tree,
    objectFormat: git.objectFormat,
    state,
    title: content.title,
    body: content.body,
    manifestDigest: content.manifestDigest,
  };
}

function parseFiles(value: unknown): ProposalFileChange[] | null {
  if (!Array.isArray(value)) return null;
  const files: ProposalFileChange[] = [];
  for (const item of value) {
    const parsed = parseFileChange(item);
    if (parsed === null) return null;
    files.push(parsed);
  }
  return files;
}

function parseInputs(value: unknown): ProposalInputFile[] | null {
  if (!Array.isArray(value)) return null;
  const inputs: ProposalInputFile[] = [];
  for (const item of value) {
    const parsed = parseInputFile(item);
    if (parsed === null) return null;
    inputs.push(parsed);
  }
  return inputs;
}

function parseTreeEntries(value: unknown): ProposalTreeEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: ProposalTreeEntry[] = [];
  for (const item of value) {
    const parsed = parseTreeEntry(item);
    if (parsed === null) return null;
    entries.push(parsed);
  }
  return entries;
}

import { decodeNormalizations } from "../release-plan/normalization.ts";
export function parseImmutableProposal(value: unknown): ImmutableProposalRecord | null {
  const data = record(value);
  if (data === null) return null;
  const identity = parseProposalIdentity(data);
  if (identity === null) return null;
  const files = parseFiles(data.files);
  if (files === null) return null;
  const inputs = parseInputs(data.inputs);
  if (inputs === null) return null;
  const treeEntries = parseTreeEntries(data.treeEntries);
  if (treeEntries === null) return null;
  if (Object.hasOwn(data, "normalizations")) {
    try {
      const normalizations = decodeNormalizations(data.normalizations);
      if (
        normalizations.some(
          (r) => r.repository !== identity.repository || r.objectFormat !== identity.objectFormat,
        )
      )
        return null;
      return { ...identity, files, inputs, treeEntries, normalizations };
    } catch {
      return null;
    }
  }
  return { ...identity, files, inputs, treeEntries };
}
