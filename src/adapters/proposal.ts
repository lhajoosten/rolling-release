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
import { canonicalJson } from "../domain/release-plan/planner.ts";
import type { PlannedReleasePlan } from "../domain/release-plan/model.ts";
import type { ProposalGenerationInput, ProposalPort } from "../ports/proposal.ts";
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
  readonly detail: string;
  readonly path: string | undefined;

  constructor(code: ProposalBlockerCode, detail: string, path?: string) {
    super(detail);
    this.name = "ProposalGenerationError";
    this.code = code;
    this.detail = detail;
    this.path = path;
  }
}

export interface ProposalAdapterOptions {
  readonly validate?: NativeValidator;
  readonly environment?: NodeJS.ProcessEnv;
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

function pythonFlavor(
  files: ReadonlyMap<string, OutputFile>,
  scope: VersionScope,
): "uv" | "poetry" {
  const root = scope.python;
  if (root === null) return "uv";
  const path = root === "" ? "pyproject.toml" : `${root}/pyproject.toml`;
  const file = files.get(path);
  if (file === undefined)
    throw new ProposalGenerationError("TREE_MISMATCH", "The Python manifest is missing.", path);
  if (!isUtf8(file.bytes))
    throw new ProposalGenerationError("INPUT_UNSAFE", "The Python manifest is not UTF-8.", path);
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

async function updateIndex(
  repository: string,
  environment: NodeJS.ProcessEnv,
  sourceRevision: string,
  source: ReadonlyMap<string, SourceFile>,
  files: ReadonlyMap<string, OutputFile>,
  format: GitObjectFormat,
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

async function checkOutput(output: string): Promise<string> {
  if (
    output.length === 0 ||
    /[\p{Cc}\p{Cf}\\]/u.test(output) ||
    output.split(/[\\/]/u).some((segment) => segment === "..")
  )
    throw new ProposalGenerationError("INPUT_UNSAFE", "The proposal output path is unsafe.");
  const absolute = resolve(output);
  const parts = absolute.split(sep).filter((part) => part.length > 0);
  let current: string = sep;
  for (const part of parts) {
    current = join(current, part);
    try {
      const stat = await lstat(current);
      if (stat.isSymbolicLink())
        throw new ProposalGenerationError(
          "INPUT_UNSAFE",
          "The proposal output traverses a symlink.",
        );
      if (current === absolute)
        throw new ProposalGenerationError(
          "OUTPUT_CONFLICT",
          "The proposal output location already exists.",
        );
    } catch (error) {
      if (error instanceof ProposalGenerationError) throw error;
      const code = errorCode(error);
      if (code === "ENOENT") continue;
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
  return absolute;
}

async function reserveOutput(output: string): Promise<void> {
  await mkdir(dirname(output), { recursive: true });
  try {
    await mkdir(output);
  } catch (error) {
    if (errorCode(error) === "EEXIST")
      throw new ProposalGenerationError(
        "OUTPUT_CONFLICT",
        "The proposal output location already exists.",
      );
    throw new ProposalGenerationError(
      "INPUT_UNSAFE",
      "The proposal output directory cannot be created.",
    );
  }
}

async function writeOutput(output: string, files: readonly OutputFile[]): Promise<void> {
  for (const file of files) {
    const target = join(output, ...file.path.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.bytes, { flag: "wx" });
    await chmod(target, file.mode === "100755" ? 0o755 : 0o644);
  }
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

async function generate(
  root: string,
  input: ProposalGenerationInput,
  validate: NativeValidator,
  environment: NodeJS.ProcessEnv,
): Promise<ReleaseProposalResult> {
  let temporary: string | null = null;
  let validationDirectory: string | null = null;
  let output: string | null = null;
  let outputCreated = false;
  let completed = false;

  try {
    const format = input.plan.objectFormat;
    if (format === null) return blocked("GIT_UNAVAILABLE");
    if (input.plan.baseline === null)
      return blocked("PLAN_BLOCKED", "The planned release has no verified baseline.");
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

    const outputPath = await checkOutput(input.output);
    output = outputPath;
    temporary = await mkdtemp(join(tmpdir(), "rolling-release-proposal-tree-"));
    const repository = join(temporary, "repository");
    await git(root, [
      "-c",
      "core.hooksPath=/dev/null",
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      "--",
      resolve(root),
      repository,
    ]);
    const sourceFiles = await readSourceFiles(root, input.plan.source, format);
    const source = new Map(sourceFiles.map((file) => [file.path, file]));
    const files = outputMap(sourceFiles);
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
      currentVersion: input.plan.baseline.version,
      nextVersion: input.plan.version,
    });
    if (!versions.ok) {
      return blocked(
        proposalCodeForFailure(versions.failure.kind),
        versions.failure.detail,
        versions.failure.path,
      );
    }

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

    const initialChanges = changedPaths(source, files);

    let nativeValidations: readonly ProposalEcosystemValidation[] = [];
    if (
      versions.scope.node !== null ||
      versions.scope.python !== null ||
      versions.scope.cargo !== null
    ) {
      validationDirectory = await mkdtemp(join(tmpdir(), "rolling-release-proposal-validation-"));
      const validationRoot = join(validationDirectory, "tree");
      await writeTreeFiles(validationRoot, files);
      const nativeInput: NativeValidationInput = {
        root: validationRoot,
        files: [...files.keys()].toSorted(compareProposalPaths),
        scope: versions.scope,
        pythonFlavor: pythonFlavor(files, versions.scope),
        environment,
      };
      try {
        nativeValidations = await validate(nativeInput);
      } catch {
        return blocked("VALIDATION_FAILED", "Native ecosystem validation could not be completed.");
      }
      const failed = nativeValidations.find((validation) => !validation.ok);
      if (failed !== undefined)
        return blocked("VALIDATION_FAILED", `${failed.command}: ${failed.detail}`);
    }

    const reviewFiles = initialChanges.map((path) => ({
      path,
      sha256: sha256(requiredOutput(files, path).bytes),
    }));
    const review: ProposalReviewRecord = {
      schema: 1,
      command: "propose",
      mode: "generate",
      repository: input.plan.repository,
      provider: "source",
      releaseBranch: "main",
      producer: input.plan.producer,
      source: input.plan.source,
      date: input.plan.date,
      objectFormat: format,
      publishImage: input.config.publishImage ?? true,
      plan: planBinding(input.plan),
      scope: versions.scope,
      inputs: sourceInputs(sourceFiles),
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

    const index = join(temporary, "index");
    const indexEnv = indexEnvironment(index);
    await updateIndex(repository, indexEnv, input.plan.source, source, files, format);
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
          input.plan.source,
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

    const changes = expectedChanges.map((path) => fileChange(source, files, path, format));
    const treeEntries: ProposalTreeEntry[] = finalEntries
      .map((entry) => ({ path: entry.path, mode: proposalMode(entry.mode), oid: entry.oid }))
      .toSorted((left, right) => compareProposalPaths(left.path, right.path));
    const manifest: ProposalManifest = {
      schemaVersion: 1,
      command: "propose",
      mode: "generate",
      repository: input.plan.repository,
      provider: "source",
      releaseBranch: "main",
      producer: input.plan.producer,
      source: input.plan.source,
      date: input.plan.date,
      objectFormat: format,
      publishImage: input.config.publishImage ?? true,
      plan: planBinding(input.plan),
      scope: versions.scope,
      inputs: sourceInputs(sourceFiles),
      files: changes,
      tree: { oid: treeOid, entries: treeEntries, digest: digest(treeEntries) },
      validation: nativeValidations,
    };
    const resultDigest = digest(manifest);
    const outputFiles = expectedChanges.map((path) => requiredOutput(files, path));
    await reserveOutput(outputPath);
    outputCreated = true;
    await writeOutput(outputPath, outputFiles);
    completed = true;
    return { status: "proposed", manifest, digest: resultDigest };
  } catch (error) {
    if (error instanceof ProposalGenerationError)
      return blocked(error.code, error.detail, error.path);
    if (error instanceof VersionScopeError)
      return blocked(proposalCodeForFailure(error.kind), error.message, error.path);
    return blocked("GIT_UNAVAILABLE", "Proposal generation failed.");
  } finally {
    if (temporary !== null)
      await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
    if (validationDirectory !== null)
      await rm(validationDirectory, { recursive: true, force: true }).catch(() => undefined);
    if (!completed && outputCreated && output !== null)
      await rm(output, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function createProposalPort(
  root: string,
  options: ProposalAdapterOptions = {},
): ProposalPort {
  const validate = options.validate ?? validateNativeEcosystems;
  const environment = options.environment ?? process.env;
  return { generate: (input) => generate(root, input, validate, environment) };
}
