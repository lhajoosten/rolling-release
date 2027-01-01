import { azureRead } from "./read.ts";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { canonicalJson, parseStableVersion } from "../../domain/release-plan/planner.ts";
import { repositoryIdentity } from "../../domain/release-plan/identity.ts";
import { parseUniqueJson } from "../../domain/config/unique-json.ts";
import type {
  PublicationObservation,
  ReleaseTagRecord,
  VendorReleaseRecord,
} from "../../domain/release/publication.ts";
import type {
  ReleasePublicationPort,
  ReleaseTagRequest,
  ReleaseReleaseRequest,
} from "../../ports/publication.ts";

const zeroObjectId = "0".repeat(40);
const maxReceiptBytes = 64 * 1024;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const packageName = /^[a-z0-9][a-z0-9_-]{1,63}$/u;

export interface AzureUniversalPackageObservation {
  readonly state: "absent" | "present" | "unknown";
  readonly bytes?: Uint8Array;
}

export interface AzureUniversalPackageTransport {
  observe(version: string): Promise<AzureUniversalPackageObservation>;
  publish(version: string, bytes: Uint8Array): Promise<"published" | "failed">;
}

export interface AzureCliRunner {
  run(args: readonly string[], environment: NodeJS.ProcessEnv): Promise<boolean>;
}

export interface AzurePublicationOptions {
  readonly organization: string;
  readonly project: string;
  readonly projectId: string;
  readonly repositoryId: string;
  readonly repository: string;
  readonly feedId: string;
  readonly packageName: string;
  readonly expectedBuildServiceId: string;
  readonly accessToken?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly packages?: AzureUniversalPackageTransport | undefined;
}

interface ReceiptFields {
  readonly schema: 1;
  readonly provider: "azure-artifacts";
  readonly feedId: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly repository: string;
  readonly tag: string;
  readonly targetOid: string;
  readonly publicationId: string;
  readonly expectedReleaseId: string | null;
  readonly idempotencyKey: string;
  readonly releaseName: string;
  readonly notes: string;
  readonly review: {
    readonly proposalId: string | null;
    readonly landingOid: string;
    readonly idempotencyKey: string;
    readonly notesDigest: string;
  };
}

interface Receipt extends ReceiptFields {
  readonly receiptDigest: string;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null;
}

function sha256(value: string): string {
  return "sha256:" + createHash("sha256").update(value).digest("hex");
}

function oid(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{40}$/u.test(value) && value !== zeroObjectId;
}

function versionForTag(tag: string): string | null {
  if (!tag.startsWith("v") || parseStableVersion(tag.slice(1)) === null) return null;
  return tag.slice(1);
}

function validOptions(options: AzurePublicationOptions): boolean {
  return (
    /^[a-z0-9][a-z0-9-]*$/u.test(options.organization) &&
    /^[a-z0-9][a-z0-9-]*$/u.test(options.project) &&
    uuid.test(options.projectId) &&
    uuid.test(options.repositoryId) &&
    uuid.test(options.feedId) &&
    uuid.test(options.expectedBuildServiceId) &&
    packageName.test(options.packageName) &&
    repositoryIdentity(options.repository, "ado") &&
    options.repository.split("/")[0] === options.organization &&
    options.repository.split("/")[1] === options.project
  );
}

function invalidRelease(request: ReleaseReleaseRequest) {
  return (
    request.name.trim() !== request.name ||
    request.name.length === 0 ||
    request.body.length === 0 ||
    (request.expectedReleaseId !== null &&
      (request.expectedReleaseId.trim() !== request.expectedReleaseId ||
        request.expectedReleaseId.length === 0)) ||
    !/^sha256:[a-f0-9]{64}$/u.test(request.idempotencyKey)
  );
}
function receiptFor(
  options: AzurePublicationOptions,
  request: ReleaseReleaseRequest,
): Uint8Array | null {
  const version = versionForTag(request.tag);
  if (
    version === null ||
    request.repository !== options.repository ||
    !oid(request.targetOid) ||
    invalidRelease(request)
  )
    return null;

  const identity = options.feedId + "/" + options.packageName + "@" + version;
  const fields: ReceiptFields = {
    schema: 1,
    provider: "azure-artifacts",
    feedId: options.feedId,
    packageName: options.packageName,
    packageVersion: version,
    repository: request.repository,
    tag: request.tag,
    targetOid: request.targetOid,
    publicationId: request.expectedReleaseId ?? identity,
    expectedReleaseId: request.expectedReleaseId,
    idempotencyKey: request.idempotencyKey,
    releaseName: request.name,
    notes: request.body,
    review: {
      proposalId: request.expectedReleaseId,
      landingOid: request.targetOid,
      idempotencyKey: request.idempotencyKey,
      notesDigest: sha256(request.body),
    },
  };
  const receipt: Receipt = {
    ...fields,
    receiptDigest: "sha256:" + createHash("sha256").update(canonicalJson(fields)).digest("hex"),
  };
  const bytes = new TextEncoder().encode(canonicalJson(receipt));
  return bytes.byteLength < maxReceiptBytes ? bytes : null;
}

function parseReceipt(
  bytes: Uint8Array,
  options: AzurePublicationOptions,
): VendorReleaseRecord | null {
  try {
    if (bytes.byteLength >= maxReceiptBytes) return null;
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const raw = object(parseUniqueJson(source));
    if (raw === null) return null;

    const request = receiptRequest(raw);
    if (!request) return null;
    const {
      repository,
      tag,
      targetOid,
      name: releaseName,
      body: notes,
      expectedReleaseId,
    } = request;
    const expected = receiptFor(options, request);
    if (!expected || !Buffer.from(bytes).equals(expected)) return null;
    return {
      id:
        expectedReleaseId ?? options.feedId + "/" + options.packageName + "@" + versionForTag(tag),
      repository,
      tag,
      name: releaseName,
      body: notes,
      targetOid,
      draft: false,
      prerelease: false,
      latest: false,
    };
  } catch {
    return null;
  }
}

async function executeAzureCli(
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
): Promise<boolean> {
  const configDirectory = await mkdtemp(join(tmpdir(), "rr-ado-az-config-"));
  try {
    return await new Promise((resolve) => {
      execFile(
        "az",
        [...args, "--only-show-errors", "--output", "none"],
        {
          encoding: "utf8",
          timeout: 60_000,
          maxBuffer: 1024 * 1024,
          env: { ...environment, AZURE_CONFIG_DIR: configDirectory },
        },
        (error) => resolve(error === null),
      );
    });
  } finally {
    await rm(configDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}
function cliEnvironment(token: string): NodeJS.ProcessEnv {
  const home = homedir();
  return {
    ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
    ...(process.env.LANG === undefined ? {} : { LANG: process.env.LANG }),
    ...(process.env.LC_ALL === undefined ? {} : { LC_ALL: process.env.LC_ALL }),
    AZURE_DEVOPS_EXT_PAT: token,
    AZURE_EXTENSION_DIR: process.env.AZURE_EXTENSION_DIR ?? join(home, ".azure", "cliextensions"),
  };
}

export function createAzureUniversalPackageTransport(
  options: AzurePublicationOptions,
  dependencies: { readonly fetch?: typeof fetch; readonly runner?: AzureCliRunner } = {},
): AzureUniversalPackageTransport {
  const fetcher = dependencies.fetch ?? options.fetch ?? fetch;
  const runner = dependencies.runner ?? { run: executeAzureCli };
  const root =
    "https://feeds.dev.azure.com/" +
    options.organization +
    "/" +
    options.project +
    "/_apis/packaging/feeds/" +
    options.feedId +
    "/packages";
  const organizationUrl = "https://dev.azure.com/" + options.organization + "/";
  const token = options.accessToken ?? "";

  function packageStatus(
    packages: (Record<string, unknown> | null)[],
    version: string,
  ): "unknown" | "absent" | "present" {
    if (packages.some((item) => item === null)) return "unknown";
    const matches = packages.filter((item) => item?.name === options.packageName);
    if (matches.length === 0) return "absent";
    if (matches.length !== 1 || !Array.isArray(matches[0]?.versions)) return "unknown";
    const versions = matches[0].versions.map(object);
    if (versions.some((item) => item === null || typeof item.version !== "string"))
      return "unknown";
    return versions.some((item) => item?.version === version) ? "present" : "absent";
  }
  async function listVersion(version: string): Promise<"absent" | "present" | "unknown"> {
    if (token.length === 0) return "unknown";
    const url = new URL(root);
    url.searchParams.set("protocolType", "upack");
    url.searchParams.set("packageNameQuery", options.packageName);
    url.searchParams.set("includeAllVersions", "true");
    url.searchParams.set("includeDeleted", "true");
    url.searchParams.set("$top", "1000");
    url.searchParams.set("api-version", "7.1-preview.1");
    try {
      const response = await fetcher(url, azureRead(token));
      if (response.status !== 200 || response.headers.has("x-ms-continuationtoken"))
        return "unknown";
      const page = object(parseUniqueJson(await response.text()));
      if (page === null || !Array.isArray(page.value) || page.continuationToken) return "unknown";
      const packages = page.value.map(object);
      return packageStatus(packages, version);
    } catch {
      return "unknown";
    }
  }

  async function run(args: readonly string[]) {
    if (token.length === 0) return false;
    return runner.run(args, cliEnvironment(token));
  }

  const common = [
    "--organization",
    organizationUrl,
    "--project",
    options.project,
    "--scope",
    "project",
    "--feed",
    options.feedId,
    "--name",
    options.packageName,
  ] as const;

  return {
    async observe(version) {
      const state = await listVersion(version);
      if (state === "absent") return { state: "absent" };
      if (state === "unknown") return { state: "unknown" };
      const directory = await mkdtemp(join(tmpdir(), "rr-ado-release-read-"));
      try {
        const ok = await run([
          "artifacts",
          "universal",
          "download",
          ...common,
          "--version",
          version,
          "--path",
          directory,
        ]);
        if (!ok) return { state: "unknown" };
        const files = await readdir(directory);
        if (files.length !== 1 || files[0] !== "release-receipt.json") return { state: "unknown" };
        const bytes = await readFile(join(directory, "release-receipt.json"));
        return bytes.byteLength < maxReceiptBytes
          ? { state: "present", bytes }
          : { state: "unknown" };
      } catch {
        return { state: "unknown" };
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      }
    },
    async publish(version, bytes) {
      if (bytes.byteLength >= maxReceiptBytes) return "failed";
      const directory = await mkdtemp(join(tmpdir(), "rr-ado-release-write-"));
      try {
        await writeFile(join(directory, "release-receipt.json"), bytes, {
          flag: "wx",
          mode: 0o600,
        });
        const ok = await run([
          "artifacts",
          "universal",
          "publish",
          ...common,
          "--version",
          version,
          "--path",
          directory,
        ]);
        return ok ? "published" : "failed";
      } catch {
        return "failed";
      } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

export function createAzureReleasePublicationPort(
  options: AzurePublicationOptions,
): ReleasePublicationPort {
  if (!validOptions(options)) throw new Error("Invalid Azure publication scope");
  const fetcher = options.fetch ?? fetch;
  const token = options.accessToken ?? "";
  const repository = options.repository;
  const project = options.projectId;
  const repo = options.repositoryId;
  const base =
    "https://dev.azure.com/" +
    options.organization +
    "/" +
    project +
    "/_apis/git/repositories/" +
    repo;
  const packageTransport =
    options.packages ?? createAzureUniversalPackageTransport(options, { fetch: fetcher });

  async function getJson(
    url: string,
  ): Promise<{ readonly status: number; readonly value: unknown }> {
    if (token.length === 0) return { status: 0, value: null };
    const response = await fetcher(url, azureRead(token));
    const text = await response.text();
    return {
      status: response.status,
      value: response.status === 200 ? parseUniqueJson(text) : null,
    };
  }

  async function isBuildService(): Promise<boolean> {
    if (token.length === 0) return false;
    try {
      const response = await getJson(
        "https://dev.azure.com/" +
          options.organization +
          "/_apis/connectionData?connectOptions=1&lastChangeId=-1&lastChangeId64=-1",
      );
      const data = object(response.value);
      const identity = data === null ? null : object(data.authenticatedUser);
      return response.status === 200 && identity?.id === options.expectedBuildServiceId;
    } catch {
      return false;
    }
  }

  function tagTarget(
    values: (Record<string, unknown> | null)[],
    tag: string,
  ): PublicationObservation<ReleaseTagRecord> {
    if (values.some((item) => item === null))
      return { state: "unknown", detail: "Azure Repos returned an invalid ref page." };
    const refName = "refs/tags/" + tag;
    const matches = values.filter((item) => item?.name === refName);
    if (matches.length === 0) return { state: "absent" };
    if (matches.length !== 1 || !oid(matches[0]?.objectId))
      return { state: "unknown", detail: "Azure Repos tag identity is incomplete." };
    const objectId = matches[0].objectId;
    const peeled = matches[0].peeledObjectId;
    const commitSha = peeled === undefined ? objectId : peeled;
    if (!oid(commitSha)) return { state: "unknown", detail: "Azure Repos tag target is invalid." };
    return {
      state: "present",
      value: {
        repository,
        tag,
        objectSha: objectId,
        commitSha,
        peeled: true,
      },
    };
  }
  async function readTag(tag: string): Promise<PublicationObservation<ReleaseTagRecord>> {
    const version = versionForTag(tag);
    if (version === null) return { state: "unknown", detail: "Invalid Azure stable tag." };
    try {
      const url =
        base + "/refs?filter=tags/" + encodeURIComponent(tag) + "&peelTags=true&api-version=7.1";
      const response = await getJson(url);
      const page = object(response.value);
      if (response.status !== 200 || page === null || !Array.isArray(page.value))
        return { state: "unknown", detail: "Azure Repos tag observation failed." };
      const values = page.value.map(object);
      return tagTarget(values, tag);
    } catch {
      return { state: "unknown", detail: "Azure Repos tag observation failed." };
    }
  }

  async function packageObservation(
    version: string,
  ): Promise<PublicationObservation<VendorReleaseRecord>> {
    try {
      const observed = await packageTransport.observe(version);
      if (observed.state === "absent") return { state: "absent" };
      if (observed.state === "unknown" || observed.bytes === undefined)
        return { state: "unknown", detail: "Azure Artifacts release receipt could not be read." };
      const record = parseReceipt(observed.bytes, options);
      return record === null
        ? { state: "unknown", detail: "Azure Artifacts release receipt is malformed." }
        : { state: "present", value: record };
    } catch {
      return { state: "unknown", detail: "Azure Artifacts release observation failed." };
    }
  }

  type TagResult = Awaited<ReturnType<ReleasePublicationPort["createTag"]>>;
  type ReleaseResult = Awaited<ReturnType<ReleasePublicationPort["publishRelease"]>>;
  function confirmedTag(
    update: Record<string, unknown> | null,
    request: ReleaseTagRequest,
  ): TagResult {
    if (
      update?.name !== "refs/tags/" + request.tag ||
      update.updateStatus !== "succeeded" ||
      update.success !== true ||
      update.oldObjectId !== zeroObjectId ||
      update.newObjectId !== request.targetOid ||
      update.repositoryId !== repo
    )
      return {
        status: "conflict",
        detail: "Azure Repos did not accept the create-only tag claim.",
      };
    return {
      status: "created",
      value: {
        repository,
        tag: request.tag,
        objectSha: request.targetOid,
        commitSha: request.targetOid,
        peeled: true,
      },
    };
  }
  async function claimTag(request: ReleaseTagRequest): Promise<TagResult> {
    try {
      const response = await fetcher(base + "/refs?api-version=7.1", {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify([
          {
            name: "refs/tags/" + request.tag,
            oldObjectId: zeroObjectId,
            newObjectId: request.targetOid,
          },
        ]),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 || response.status === 403)
        return { status: "denied", detail: "Azure Repos denied tag creation." };
      if (response.status !== 200)
        return { status: "lost", detail: "Azure Repos tag response was not confirmed." };
      const body = object(parseUniqueJson(await response.text()));
      const updates = body?.value;
      const update = Array.isArray(updates) && updates.length === 1 ? object(updates[0]) : null;
      return confirmedTag(update, request);
    } catch {
      return { status: "lost", detail: "Azure Repos tag response was lost." };
    }
  }
  async function storePackage(version: string, bytes: Uint8Array): Promise<ReleaseResult> {
    let result: "published" | "failed";
    try {
      result = await packageTransport.publish(version, bytes);
    } catch {
      result = "failed";
    }
    const after = await packageObservation(version);
    if (after.state === "present") {
      const expected = parseReceipt(bytes, options);
      if (expected === null || canonicalJson(after.value) !== canonicalJson(expected))
        return { status: "conflict", value: after.value };
      return {
        status: result === "published" ? "created" : "existing",
        value: after.value,
      };
    }
    if (after.state === "absent")
      return {
        status: "lost",
        detail: "Azure Artifacts publication was not visible on readback.",
      };
    return { status: "lost", detail: "Azure Artifacts publication readback is unavailable." };
  }
  return {
    capabilities: {
      createTag: true,
      publishRelease: true,
      immutableTags: true,
      consistentReads: true,
      humanMerge: true,
    },
    observeTag: async ({ repository: requested, tag }) => {
      if (requested !== repository)
        return { state: "unknown", detail: "Azure Repos repository scope mismatch." };
      return readTag(tag);
    },
    observeRelease: async ({ repository: requested, tag }) => {
      const version = versionForTag(tag);
      if (requested !== repository || version === null)
        return { state: "unknown", detail: "Azure Artifacts release scope mismatch." };
      return packageObservation(version);
    },
    createTag: async (request: ReleaseTagRequest) => {
      if (
        request.repository !== repository ||
        versionForTag(request.tag) === null ||
        !oid(request.targetOid)
      )
        return {
          status: "denied",
          detail: "Azure Repos tag request is outside the approved scope.",
        };
      if (!(await isBuildService()))
        return {
          status: "denied",
          detail: "Azure Repos writer identity is not the project Build Service.",
        };
      const before = await readTag(request.tag);
      if (before.state === "present")
        return before.value.commitSha === request.targetOid
          ? { status: "existing", value: before.value }
          : { status: "conflict", value: before.value };
      if (before.state !== "absent")
        return { status: "lost", detail: "Azure Repos tag state is unknown." };
      return claimTag(request);
    },
    publishRelease: async (request: ReleaseReleaseRequest) => {
      if (request.repository !== repository)
        return {
          status: "denied",
          detail: "Azure Artifacts release request is outside the approved scope.",
        };
      if (!(await isBuildService()))
        return {
          status: "denied",
          detail: "Azure Artifacts publisher is not the project Build Service.",
        };
      const version = versionForTag(request.tag);
      const bytes = receiptFor(options, request);
      if (version === null || bytes === null)
        return {
          status: "denied",
          detail: "Azure Artifacts release receipt is invalid or exceeds 64 KiB.",
        };
      const tag = await readTag(request.tag);
      if (!tagMatches(tag, request.targetOid))
        return {
          status: "conflict",
          detail: "The Azure tag does not identify the reviewed landing.",
        };
      const before = await packageObservation(version);
      if (before.state === "present") {
        const expected = parseReceipt(bytes, options);
        if (expected === null || canonicalJson(before.value) !== canonicalJson(expected))
          return { status: "conflict", value: before.value };
        return { status: "existing", value: before.value };
      }
      if (before.state !== "absent")
        return { status: "lost", detail: "Azure Artifacts release state is unknown." };
      return storePackage(version, bytes);
    },
  };
}

function receiptRequest(raw: Record<string, unknown>): ReleaseReleaseRequest | null {
  const { repository, tag, targetOid, releaseName, notes, expectedReleaseId, idempotencyKey } = raw;
  if (
    typeof repository !== "string" ||
    typeof tag !== "string" ||
    typeof targetOid !== "string" ||
    typeof releaseName !== "string" ||
    typeof notes !== "string" ||
    (expectedReleaseId !== null && typeof expectedReleaseId !== "string") ||
    typeof idempotencyKey !== "string"
  )
    return null;
  return {
    repository,
    tag,
    targetOid,
    name: releaseName,
    body: notes,
    expectedReleaseId,
    idempotencyKey,
  };
}

function tagMatches(observed: PublicationObservation<ReleaseTagRecord>, target: string) {
  return observed.state === "present" && observed.value.commitSha === target;
}
