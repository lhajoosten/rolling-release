import { proposalDraftSummary } from "../domain/release-plan/draft-summary.ts";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { getStaticTOMLValue, parseTOML } from "toml-eslint-parser";
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

import {
  gitObjectFormat,
  isFullGitObjectId,
  type GitObjectFormat,
} from "../domain/git/object-id.ts";
import {
  makeProposalBlocker,
  type ProposalBlockerCode,
  type ProposalBlockerDetails,
  type ProposalFileChange,
  type ProposalFileMode,
  type ProposalEcosystemValidation,
  type ProposalInputFile,
  type ProposalLineEndings,
  type ProposalManifest,
  type ProposalReviewRecord,
  type ProposalTreeEntry,
  type ReleaseProposalResult,
} from "../domain/proposal/model.ts";
import {
  compareProposalPaths,
  isSafeProposalPath,
  observeLineEndings,
  proposalCodeForFailure,
} from "../domain/proposal/transaction.ts";
import { VersionScopeError } from "../domain/proposal/errors.ts";
import { planVersionUpdates } from "../domain/proposal/version-files.ts";
import { record } from "../domain/versions/version-adapters.ts";
import type { VersionScope } from "../domain/proposal/scope.ts";
import { renderProposalBody } from "../domain/proposal/body.ts";
import { canonicalJson } from "../domain/release-plan/planner.ts";
import type { PlannedReleasePlan } from "../domain/release-plan/model.ts";
import type { ProposalGenerationInput, ProposalPort } from "../ports/proposal.ts";
import { publishProposal } from "./proposal-output.ts";
import { gitEnvironment } from "./git.ts";
import {
  validateNativeEcosystems,
  type NativeValidationInput,
  type NativeValidator,
} from "./proposal-native.ts";

const changelogPath = "CHANGELOG.md";
const reviewPath = ".rolling-release/review.json";
const maxFileBytes = 16 * 1024 * 1024;

type RegularMode = "100644" | "100755";

interface TreeEntry {
  readonly path: string;
  readonly mode: RegularMode;
  readonly oid: string;
}

interface SourceFile extends TreeEntry {
  readonly bytes: Buffer;
}

interface OutputFile {
  readonly path: string;
  readonly mode: RegularMode;
  readonly bytes: Buffer;
}

interface ProcessResult {
  readonly ok: boolean;
  readonly stdout: Buffer;
  readonly stderr: string;
}

class ProposalGenerationError extends Error {
  readonly code: ProposalBlockerCode;
  readonly detail: string | undefined;
  readonly path: string | undefined;

  constructor(code: ProposalBlockerCode, detail?: string, path?: string) {
    super(detail);
    this.name = "ProposalGenerationError";
    this.code = code;
    this.detail = detail;
    this.path = path;
  }
}

export interface ProposalAdapterOptions {
  readonly validate?: NativeValidator;
  readonly signal?: AbortSignal | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  readonly commitIdentity?: { readonly name: string; readonly email?: string };
}

function blocked(code: ProposalBlockerCode, detail?: string, path?: string): ReleaseProposalResult {
  const details: ProposalBlockerDetails | undefined =
    detail === undefined && path === undefined
      ? undefined
      : {
          ...(detail === undefined ? {} : { detail }),
          ...(path === undefined ? {} : { path }),
        };
  return { status: "blocked", blockers: [makeProposalBlocker(code, details)] };
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return String(error.code);
}

function runProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  input?: Buffer,
): Promise<ProcessResult> {
  return new Promise((resolveProcess) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        encoding: "buffer",
        timeout: 10_000,
        maxBuffer: maxFileBytes,
        env,
      },
      (error, stdout, stderr) => {
        resolveProcess({
          ok: error === null,
          stdout,
          stderr: stderr.toString("utf8"),
        });
      },
    );
    child.stdin?.end(input);
  });
}

async function git(
  root: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = gitEnvironment(),
  input?: Buffer,
): Promise<Buffer> {
  const result = await runProcess(
    "git",
    ["--no-pager", "--no-optional-locks", "--no-replace-objects", ...args],
    root,
    env,
    input,
  );
  if (!result.ok) {
    const command = args.find((argument) => !argument.startsWith("-")) ?? "command";
    throw new ProposalGenerationError("GIT_UNAVAILABLE", `Git ${command} failed.`);
  }
  return result.stdout;
}

function blobOid(bytes: Buffer, format: GitObjectFormat): string {
  return createHash(format === "sha1" ? "sha1" : "sha256")
    .update(`blob ${String(bytes.length)}\u0000`)
    .update(bytes)
    .digest("hex");
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function digest(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

function proposalMode(mode: RegularMode): ProposalFileMode {
  return mode === "100755" ? "executable" : "regular";
}

function treeEntry(
  treeRecord: string,
  format: GitObjectFormat,
  paths: ReadonlySet<string>,
): TreeEntry {
  const tab = treeRecord.indexOf("\t");
  if (tab < 0) throw new ProposalGenerationError("GIT_UNAVAILABLE", "Malformed Git tree record.");
  const header = treeRecord.slice(0, tab);
  const path = treeRecord.slice(tab + 1);
  const parts = header.split(" ");
  if (parts.length !== 3 || !isSafeProposalPath(path) || paths.has(path)) {
    throw new ProposalGenerationError(
      "INPUT_UNSAFE",
      "The Git tree contains an unsafe path.",
      path,
    );
  }
  const [mode, type, oid] = parts;
  if (mode !== "100644" && mode !== "100755") {
    throw new ProposalGenerationError(
      "INPUT_UNSAFE",
      "Symlinks and non-regular files are rejected.",
      path,
    );
  }
  if (type !== "blob" || !isFullGitObjectId(oid) || gitObjectFormat(oid) !== format) {
    throw new ProposalGenerationError(
      "GIT_UNAVAILABLE",
      "The Git tree contains invalid object evidence.",
      path,
    );
  }

  return { path, mode, oid };
}

function parseTree(buffer: Buffer, format: GitObjectFormat): TreeEntry[] {
  if (!isUtf8(buffer)) {
    throw new ProposalGenerationError("INPUT_UNSAFE", "The Git tree contains non-UTF-8 paths.");
  }
  const text = buffer.toString("utf8");
  if (text === "") return [];
  const records = text.split("\u0000");
  if (records.at(-1) !== "") {
    throw new ProposalGenerationError("GIT_UNAVAILABLE", "The Git tree record is incomplete.");
  }
  records.pop();
  const entries: TreeEntry[] = [];
  const paths = new Set<string>();
  for (const treeRecord of records) {
    const { path, mode, oid } = treeEntry(treeRecord, format, paths);
    paths.add(path);
    entries.push({ path, mode, oid });
  }
  return entries;
}

async function readSourceFiles(
  root: string,
  source: string,
  format: GitObjectFormat,
): Promise<SourceFile[]> {
  const entries = parseTree(await git(root, ["ls-tree", "-rz", "--full-tree", source]), format);
  const files: SourceFile[] = [];
  for (const entry of entries) {
    const bytes = await git(root, ["cat-file", "blob", entry.oid]);
    if (bytes.length > maxFileBytes || blobOid(bytes, format) !== entry.oid) {
      throw new ProposalGenerationError(
        "GIT_UNAVAILABLE",
        "A tracked blob does not match its Git OID.",
        entry.path,
      );
    }
    files.push({ ...entry, bytes });
  }
  return files;
}

function sourceInputs(files: readonly SourceFile[]): ProposalInputFile[] {
  return files
    .map((file) => ({ path: file.path, oid: file.oid, sha256: sha256(file.bytes) }))
    .toSorted((left, right) => compareProposalPaths(left.path, right.path));
}

function outputMap(files: readonly SourceFile[]): Map<string, OutputFile> {
  return new Map(
    files.map((file) => [file.path, { path: file.path, mode: file.mode, bytes: file.bytes }]),
  );
}

function requiredOutput(files: ReadonlyMap<string, OutputFile>, path: string): OutputFile {
  const file = files.get(path);
  if (file === undefined)
    throw new ProposalGenerationError("TREE_MISMATCH", "A generated file is missing.", path);
  return file;
}

function changedPaths(
  source: ReadonlyMap<string, SourceFile>,
  output: ReadonlyMap<string, OutputFile>,
): string[] {
  const paths: string[] = [];
  for (const file of output.values()) {
    const input = source.get(file.path);
    if (input === undefined || input.mode !== file.mode || !input.bytes.equals(file.bytes))
      paths.push(file.path);
  }
  for (const path of source.keys()) if (!output.has(path)) paths.push(path);
  return paths.toSorted(compareProposalPaths);
}

function textBytes(content: string, path: string): Buffer {
  const bytes = Buffer.from(content, "utf8");
  if (bytes.toString("utf8") !== content) {
    throw new ProposalGenerationError("INPUT_UNSAFE", "Generated text is not valid UTF-8.", path);
  }
  return bytes;
}

function fileChange(
  source: ReadonlyMap<string, SourceFile>,
  output: ReadonlyMap<string, OutputFile>,
  path: string,
  format: GitObjectFormat,
): ProposalFileChange {
  const file = requiredOutput(output, path);
  const input = source.get(path);
  if (input !== undefined && !isUtf8(input.bytes)) {
    throw new ProposalGenerationError("INPUT_UNSAFE", "A changed input is not UTF-8.", path);
  }
  if (!isUtf8(file.bytes)) {
    throw new ProposalGenerationError("INPUT_UNSAFE", "A changed output is not UTF-8.", path);
  }
  const inputText = input === undefined ? null : input.bytes.toString("utf8");
  const outputText = file.bytes.toString("utf8");
  const lineEndings: ProposalLineEndings = {
    input: inputText === null ? null : observeLineEndings(inputText),
    output: observeLineEndings(outputText),
  };
  return {
    path,
    mode: proposalMode(file.mode),
    inputOid: input?.oid ?? null,
    inputSha256: input === undefined ? null : sha256(input.bytes),
    outputOid: blobOid(file.bytes, format),
    outputSha256: sha256(file.bytes),
    lineEndings,
  };
}

function planBinding(plan: PlannedReleasePlan): ProposalManifest["plan"] {
  return {
    digest: plan.digest,
    version: plan.version,
    baseline: plan.baseline,
  };
}

function manifestFlavor(file: OutputFile, path: string): "uv" | "poetry" {
  let data: unknown;
  try {
    data = getStaticTOMLValue(parseTOML(file.bytes.toString("utf8")));
  } catch {
    throw new ProposalGenerationError(
      "LAYOUT_UNSUPPORTED",
      "The Python manifest is invalid TOML.",
      path,
    );
  }
  if (!record(data) || !record(data.tool) || !record(data.tool.poetry)) return "uv";
  return "poetry";
}

function pythonFlavor(
  files: ReadonlyMap<string, OutputFile>,
  scope: VersionScope,
): "uv" | "poetry" {
  const root = scope.python;
  if (root === null) return "uv";
  const prefix = root === "" ? "" : `${root}/`;
  if (files.has(`${prefix}poetry.lock`)) return "poetry";
  if (files.has(`${prefix}uv.lock`)) return "uv";
  const path = root === "" ? "pyproject.toml" : `${root}/pyproject.toml`;
  const file = files.get(path);
  if (file === undefined)
    throw new ProposalGenerationError("TREE_MISMATCH", "The Python manifest is missing.", path);
  if (!isUtf8(file.bytes))
    throw new ProposalGenerationError("INPUT_UNSAFE", "The Python manifest is not UTF-8.", path);
  return manifestFlavor(file, path);
}

async function writeTreeFiles(root: string, files: ReadonlyMap<string, OutputFile>): Promise<void> {
  await mkdir(root, { recursive: true });
  for (const file of files.values()) {
    const target = join(root, ...file.path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.bytes, { flag: "wx" });
    await chmod(target, file.mode === "100755" ? 0o755 : 0o644);
  }
}

function indexEnvironment(index: string): NodeJS.ProcessEnv {
  const environment = gitEnvironment();
  environment.GIT_INDEX_FILE = index;
  return environment;
}

async function writeBlob(
  repository: string,
  environment: NodeJS.ProcessEnv,
  file: OutputFile,
  format: GitObjectFormat,
): Promise<string> {
  const result = await git(
    repository,
    ["hash-object", "-w", "--no-filters", "--stdin"],
    environment,
    file.bytes,
  );
  const oid = result.toString("utf8").trim();
  if (oid !== blobOid(file.bytes, format))
    throw new ProposalGenerationError(
      "GIT_UNAVAILABLE",
      "Git wrote a blob that does not match the generated bytes.",
      file.path,
    );
  return oid;
}

interface ProposalTree {
  readonly repository: string;
  readonly sourceRevision: string;
  readonly source: ReadonlyMap<string, SourceFile>;
  readonly files: ReadonlyMap<string, OutputFile>;
  readonly format: GitObjectFormat;
}
async function updateIndex(
  { repository, sourceRevision, source, files, format }: ProposalTree,
  environment: NodeJS.ProcessEnv,
): Promise<void> {
  await git(repository, ["read-tree", sourceRevision], environment);
  for (const file of files.values()) {
    const input = source.get(file.path);
    const unchanged =
      input !== undefined && input.mode === file.mode && input.bytes.equals(file.bytes);
    const oid = unchanged ? input.oid : await writeBlob(repository, environment, file, format);
    await git(
      repository,
      ["update-index", "--add", "--cacheinfo", `${file.mode},${oid},${file.path}`],
      environment,
    );
  }
  for (const path of source.keys())
    if (!files.has(path))
      await git(repository, ["update-index", "--force-remove", "--", path], environment);
}

async function inspectOutputComponent(current: string, absolute: string): Promise<void> {
  try {
    const stat = await lstat(current);
    if (stat.isSymbolicLink())
      throw new ProposalGenerationError("INPUT_UNSAFE", "The proposal output traverses a symlink.");
    if (current === absolute)
      throw new ProposalGenerationError(
        "OUTPUT_CONFLICT",
        "The proposal output location already exists.",
      );
  } catch (error) {
    if (error instanceof ProposalGenerationError) throw error;
    const code = errorCode(error);
    if (code === "ENOENT") return;
    if (code === "ENOTDIR")
      throw new ProposalGenerationError(
        "INPUT_UNSAFE",
        "The proposal output parent is not a directory.",
      );
    throw new ProposalGenerationError(
      "INPUT_UNSAFE",
      "The proposal output path cannot be inspected.",
    );
  }
}

async function checkOutput(output: string): Promise<string> {
  if (
    output.length === 0 ||
    /[\p{Cc}\p{Cf}\\]/u.test(output) ||
    output.split(/[\\/]/u).some((segment) => segment === ".." || segment.toLowerCase() === ".git")
  )
    throw new ProposalGenerationError("INPUT_UNSAFE", "The proposal output path is unsafe.");
  const absolute = resolve(output);
  if (absolute === sep)
    throw new ProposalGenerationError("INPUT_UNSAFE", "Invalid output directory.");
  const parts = absolute.split(sep).filter((part) => part.length > 0);
  let current: string = sep;
  for (const part of parts) {
    current = join(current, part);
    await inspectOutputComponent(current, absolute);
  }
  return absolute;
}

function parseDiff(buffer: Buffer): string[] {
  if (!isUtf8(buffer))
    throw new ProposalGenerationError("INPUT_UNSAFE", "The Git diff contains invalid paths.");
  const text = buffer.toString("utf8");
  if (text === "") return [];
  const paths = text.split("\u0000");
  if (paths.at(-1) !== "")
    throw new ProposalGenerationError("TREE_MISMATCH", "The Git diff is incomplete.");
  paths.pop();
  if (paths.some((path) => !isSafeProposalPath(path)))
    throw new ProposalGenerationError("INPUT_UNSAFE", "The Git diff contains an unsafe path.");
  return paths.toSorted(compareProposalPaths);
}

function samePaths(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((path, index) => path === right[index]);
}

async function checkSource(
  root: string,
  input: ProposalGenerationInput,
  format: GitObjectFormat,
): Promise<ReleaseProposalResult | null> {
  if (
    input.evidence.source !== input.plan.source ||
    input.evidence.repository !== input.plan.repository ||
    input.evidence.provider !== input.plan.provider ||
    input.plan.releaseBranch !== "main"
  )
    return blocked("PLAN_BLOCKED", "The plan and evidence identities differ.");

  const head = (await git(root, ["rev-parse", "--verify", "HEAD^{commit}"]))
    .toString("utf8")
    .trim();
  const branch = (await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]))
    .toString("utf8")
    .trim();
  if (
    !isFullGitObjectId(head) ||
    gitObjectFormat(head) !== format ||
    head !== input.plan.source ||
    branch !== input.plan.releaseBranch
  )
    return blocked(
      "PLAN_BLOCKED",
      "The inspected HEAD or release branch no longer matches the plan.",
    );

  return null;
}

async function cloneSource(root: string, temporary: string) {
  const repository = join(temporary, "repository");
  await git(root, [
    "-c",
    "core.hooksPath=/dev/null",
    "clone",
    "--quiet",
    "--no-local",
    "--no-checkout",
    "--",
    resolve(root),
    repository,
  ]);

  return repository;
}

function planFiles(
  input: ProposalGenerationInput,
  currentVersion: string | null,
  sourceFiles: readonly SourceFile[],
  source: ReadonlyMap<string, SourceFile>,
) {
  const paths = sourceFiles.map((file) => file.path).toSorted(compareProposalPaths);
  const read = (path: string): string | null => {
    const file = source.get(path);
    if (file === undefined) return null;
    if (!isUtf8(file.bytes) || file.bytes.includes(0)) {
      throw new VersionScopeError(
        "input-unsafe",
        "A version input is binary or invalid UTF-8.",
        path,
      );
    }
    return file.bytes.toString("utf8");
  };
  const versions = planVersionUpdates({
    paths,
    read,
    directories: input.config.versionDirectories ?? {},
    currentVersion: currentVersion,
    nextVersion: input.plan.version,
  });

  if (!versions.ok) {
    throw new ProposalGenerationError(
      proposalCodeForFailure(versions.failure.kind),
      versions.failure.detail,
      versions.failure.path,
    );
  }

  return versions;
}

type PlannedFiles = Extract<ReturnType<typeof planVersionUpdates>, { ok: true }>;

function prepareFiles(
  input: ProposalGenerationInput,
  versions: PlannedFiles,
  source: ReadonlyMap<string, SourceFile>,
  files: Map<string, OutputFile>,
) {
  const plannedPaths = new Set<string>();
  for (const change of versions.files) {
    const inputFile = source.get(change.path);
    if (
      plannedPaths.has(change.path) ||
      !isSafeProposalPath(change.path) ||
      inputFile === undefined
    )
      throw new ProposalGenerationError(
        "TREE_MISMATCH",
        "The version planner returned an invalid allowlist entry.",
        change.path,
      );
    plannedPaths.add(change.path);
    files.set(change.path, {
      path: change.path,
      mode: inputFile.mode,
      bytes: textBytes(change.content, change.path),
    });
  }

  const changelogMode = source.get(changelogPath)?.mode ?? "100644";
  files.set(changelogPath, {
    path: changelogPath,
    mode: changelogMode,
    bytes: textBytes(input.plan.changelog, changelogPath),
  });
}

async function validateVersions(
  versions: PlannedFiles,
  files: ReadonlyMap<string, OutputFile>,
  {
    validate,
    environment,
    signal,
  }: { validate: NativeValidator; environment: NodeJS.ProcessEnv; signal: AbortSignal | undefined },
) {
  let nativeValidations: readonly ProposalEcosystemValidation[] = [];
  if (
    versions.scope.node === null &&
    versions.scope.python === null &&
    versions.scope.cargo === null
  )
    return [];

  const validationDirectory = await mkdtemp(join(tmpdir(), "rolling-release-proposal-validation-"));
  try {
    const validationRoot = join(validationDirectory, "tree");
    await writeTreeFiles(validationRoot, files);
    const nativeInput: NativeValidationInput = {
      root: validationRoot,
      files: [...files.keys()].toSorted(compareProposalPaths),
      scope: versions.scope,
      pythonFlavor: pythonFlavor(files, versions.scope),
      environment,
      signal,
    };
    try {
      nativeValidations = await validate(nativeInput);
    } catch {
      if (signal?.aborted) throw new ProposalGenerationError("GENERATION_CANCELLED");
      throw new ProposalGenerationError(
        "VALIDATION_FAILED",
        "Native ecosystem validation could not be completed.",
      );
    }
    if (signal?.aborted) throw new ProposalGenerationError("GENERATION_CANCELLED");
    const failed = nativeValidations.find((validation) => !validation.ok);
    if (failed !== undefined)
      throw new ProposalGenerationError("VALIDATION_FAILED", `${failed.command}: ${failed.detail}`);
    return nativeValidations;
  } finally {
    await rm(validationDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

function appendReview(
  input: ProposalGenerationInput,
  tree: ProposalTree,
  files: Map<string, OutputFile>,
  versions: PlannedFiles,
  nativeValidations: readonly ProposalEcosystemValidation[],
) {
  const { source, format } = tree;
  const sourceFiles = [...source.values()];
  const reviewFiles = changedPaths(source, files).map((path) => ({
    path,
    sha256: sha256(requiredOutput(files, path).bytes),
  }));
  const identity = {
    producer: input.plan.producer,
    source: input.plan.source,
    date: input.plan.date,
    objectFormat: format,
    publishImage: input.config.publishImage ?? true,
    plan: planBinding(input.plan),
    scope: versions.scope,
    inputs: sourceInputs(sourceFiles),
  };
  const review: ProposalReviewRecord = {
    schema: 1,
    command: "propose",
    mode: "generate",
    repository: input.plan.repository,
    provider: input.plan.provider,
    releaseBranch: "main",
    ...identity,
    files: reviewFiles,
    validation: nativeValidations,
  };
  const reviewMode = source.get(reviewPath)?.mode ?? "100644";
  const reviewFile: OutputFile = {
    path: reviewPath,
    mode: reviewMode,
    bytes: textBytes(`${JSON.stringify(review, null, 2)}\n`, reviewPath),
  };
  files.set(reviewPath, reviewFile);

  return identity;
}

async function writeVerifiedTree(temporary: string, tree: ProposalTree, versions: PlannedFiles) {
  const { repository, source, files, format, sourceRevision } = tree;
  const index = join(temporary, "index");
  const indexEnv = indexEnvironment(index);
  await updateIndex(tree, indexEnv);
  const treeOid = (await git(repository, ["write-tree"], indexEnv)).toString("utf8").trim();
  if (!isFullGitObjectId(treeOid) || gitObjectFormat(treeOid) !== format)
    throw new ProposalGenerationError(
      "GIT_UNAVAILABLE",
      "Git returned an invalid proposal tree OID.",
    );
  const actualChanges = parseDiff(
    await git(
      repository,
      [
        "diff",
        "--name-only",
        "-z",
        "--no-ext-diff",
        "--no-textconv",
        sourceRevision,
        treeOid,
        "--",
      ],
      indexEnv,
    ),
  );
  const expectedChanges = changedPaths(source, files);
  if (!samePaths(actualChanges, expectedChanges))
    throw new ProposalGenerationError(
      "TREE_MISMATCH",
      "The generated Git diff differs from the exact allowlist.",
    );
  const allowedChanges = new Set<string>([
    ...versions.files.map((change) => change.path),
    changelogPath,
    reviewPath,
  ]);
  if (actualChanges.some((path) => !allowedChanges.has(path)))
    throw new ProposalGenerationError(
      "TREE_MISMATCH",
      "The generated Git diff contains a path outside the allowlist.",
    );

  return { treeOid, indexEnv, expectedChanges };
}

async function verifyEntries({ repository, format, files }: ProposalTree, treeOid: string) {
  const finalEntries = parseTree(
    await git(repository, ["ls-tree", "-rz", "--full-tree", treeOid]),
    format,
  );
  const finalByPath = new Map(finalEntries.map((entry) => [entry.path, entry]));
  if (finalEntries.length !== files.size)
    throw new ProposalGenerationError("TREE_MISMATCH", "The proposal tree is incomplete.");
  for (const file of files.values()) {
    const entry = finalByPath.get(file.path);
    if (
      entry === undefined ||
      entry.mode !== file.mode ||
      entry.oid !== blobOid(file.bytes, format)
    )
      throw new ProposalGenerationError(
        "TREE_MISMATCH",
        "A generated file does not match the proposal tree.",
        file.path,
      );
  }
  for (const entry of finalEntries)
    if (!files.has(entry.path))
      throw new ProposalGenerationError(
        "TREE_MISMATCH",
        "The proposal tree contains an unexpected file.",
        entry.path,
      );

  return finalEntries;
}

async function commitProposal(
  { repository, format }: ProposalTree,
  treeOid: string,
  indexEnv: NodeJS.ProcessEnv,
  input: ProposalGenerationInput,
  commitIdentity: { readonly name: string; readonly email?: string },
) {
  if (
    !commitIdentity.name ||
    commitIdentity.name.trim() !== commitIdentity.name ||
    /[\p{Cc}]/u.test(commitIdentity.name)
  )
    throw new ProposalGenerationError("GIT_UNAVAILABLE", "Invalid proposal commit identity.");
  const email = commitIdentity.email ?? "";
  if (email.trim() !== email || /[\p{Cc}]/u.test(email))
    throw new ProposalGenerationError("GIT_UNAVAILABLE", "Invalid proposal commit identity.");
  const commitEnvironment = {
    ...indexEnv,
    GIT_AUTHOR_NAME: commitIdentity.name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: commitIdentity.name,
    GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_DATE: `${input.plan.date}T00:00:00Z`,
    GIT_COMMITTER_DATE: `${input.plan.date}T00:00:00Z`,
  };
  const proposalHead = (
    await git(
      repository,
      ["commit-tree", treeOid, "-p", input.plan.source],
      commitEnvironment,
      Buffer.from(`${input.plan.title}\n`),
    )
  )
    .toString("utf8")
    .trim();
  if (!isFullGitObjectId(proposalHead) || gitObjectFormat(proposalHead) !== format)
    throw new ProposalGenerationError(
      "GIT_UNAVAILABLE",
      "Git returned an invalid proposal head OID.",
    );

  return proposalHead;
}

function buildManifest(
  input: ProposalGenerationInput,
  { source, files, format }: ProposalTree,
  identity: ReturnType<typeof appendReview>,
  proof: {
    expectedChanges: readonly string[];
    finalEntries: readonly TreeEntry[];
    treeOid: string;
    proposalHead: string;
    nativeValidations: readonly ProposalEcosystemValidation[];
  },
) {
  const { expectedChanges, finalEntries, treeOid, proposalHead, nativeValidations } = proof;
  const changes = expectedChanges.map((path) => fileChange(source, files, path, format));
  const treeEntries: ProposalTreeEntry[] = finalEntries
    .map((entry) => ({ path: entry.path, mode: proposalMode(entry.mode), oid: entry.oid }))
    .toSorted((left, right) => compareProposalPaths(left.path, right.path));
  const manifest: ProposalManifest = {
    schemaVersion: 1,
    command: "propose",
    mode: "generate",
    repository: input.plan.repository,
    provider: input.plan.provider,
    releaseBranch: "main",
    ...identity,
    files: changes,
    tree: { oid: treeOid, entries: treeEntries, digest: digest(treeEntries) },
    head: proposalHead,
    validation: nativeValidations,
  };

  return manifest;
}

async function publishResult(
  root: string,
  tree: ProposalTree,
  manifest: ProposalManifest,
  expectedChanges: readonly string[],
  options: {
    outputPath: string | null;
    signal: AbortSignal | undefined;
    input: ProposalGenerationInput;
  },
): Promise<ReleaseProposalResult> {
  const { files, sourceRevision } = tree;
  const { signal, outputPath, input } = options;
  const { receipt, text } = proposalDraftSummary(input.plan, input.evidence.draftSummary);
  const finalManifest = receipt ? { ...manifest, draftSummary: receipt } : manifest;
  const resultDigest = digest(finalManifest);
  const pullRequestBody = renderProposalBody(
    input.plan,
    input.evidence.pullRequests,
    manifest.head,
    text,
  );
  if (signal?.aborted) return blocked("GENERATION_CANCELLED");
  if (outputPath !== null) {
    const outputFiles = new Map(expectedChanges.map((path) => [path, requiredOutput(files, path)]));
    const failure = await publishProposal({
      root,
      source: sourceRevision,
      output: outputPath,
      signal,
      write: (stage) => writeTreeFiles(stage, outputFiles),
    });
    if (failure) return blocked(failure);
  }
  return {
    status: "proposed",
    manifest: finalManifest,
    digest: resultDigest,
    pullRequestBody,
  };
}

interface GenerationContext {
  environment: NodeJS.ProcessEnv;
  signal: AbortSignal | undefined;
  commitIdentity: { readonly name: string; readonly email?: string };
}
async function generate(
  root: string,
  input: ProposalGenerationInput,
  validate: NativeValidator,
  context: GenerationContext,
): Promise<ReleaseProposalResult> {
  try {
    return await generateTree(root, input, validate, context);
  } catch (error) {
    if (error instanceof ProposalGenerationError)
      return blocked(error.code, error.detail, error.path);
    if (error instanceof VersionScopeError)
      return blocked(proposalCodeForFailure(error.kind), error.message, error.path);
    return blocked("GIT_UNAVAILABLE", "Proposal generation failed.");
  }
}
async function generateTree(
  root: string,
  input: ProposalGenerationInput,
  validate: NativeValidator,
  { environment, signal, commitIdentity }: GenerationContext,
): Promise<ReleaseProposalResult> {
  let temporary: string | null = null;

  try {
    const format = input.plan.objectFormat;
    if (format === null) return blocked("GIT_UNAVAILABLE");
    if (input.plan.baseline === null)
      return blocked("PLAN_BLOCKED", "The planned release has no verified baseline.");
    const invalid = await checkSource(root, input, format);
    if (invalid) return invalid;
    const outputPath = input.output === null ? null : await checkOutput(input.output);
    if (signal?.aborted) return blocked("GENERATION_CANCELLED");
    temporary = await mkdtemp(join(tmpdir(), "rolling-release-proposal-tree-"));
    const repository = await cloneSource(root, temporary);
    const sourceFiles = await readSourceFiles(root, input.plan.source, format);
    const source = new Map(sourceFiles.map((file) => [file.path, file]));
    const files = outputMap(sourceFiles);
    const versions = planFiles(input, input.plan.baseline.version, sourceFiles, source);
    prepareFiles(input, versions, source, files);

    const nativeValidations = await validateVersions(versions, files, {
      validate,
      environment,
      signal,
    });
    const tree = { repository, sourceRevision: input.plan.source, source, files, format };
    const identity = appendReview(input, tree, files, versions, nativeValidations);
    const { treeOid, indexEnv, expectedChanges } = await writeVerifiedTree(
      temporary,
      tree,
      versions,
    );
    const finalEntries = await verifyEntries(tree, treeOid);
    const proposalHead = await commitProposal(tree, treeOid, indexEnv, input, commitIdentity);
    const manifest = buildManifest(input, tree, identity, {
      expectedChanges,
      finalEntries,
      treeOid,
      proposalHead,
      nativeValidations,
    });
    return await publishResult(root, tree, manifest, expectedChanges, {
      outputPath,
      signal,
      input,
    });
  } finally {
    if (temporary !== null)
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function createProposalPort(
  root: string,
  options: ProposalAdapterOptions = {},
): ProposalPort {
  const validate = options.validate ?? validateNativeEcosystems;
  const environment = options.environment ?? process.env;
  const commitIdentity = options.commitIdentity ?? {
    name: "Rolling Release",
    email: "rolling-release@example.invalid",
  };
  return {
    generate: (input) =>
      generate(root, input, validate, { environment, signal: options.signal, commitIdentity }),
  };
}
