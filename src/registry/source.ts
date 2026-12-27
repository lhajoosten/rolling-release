import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, openAsBlob } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitEnvironment, isFullGitObjectId } from "../git.ts";
import {
  configDescriptor,
  hash,
  readManifestBytes,
  unpackImageContext,
  mediaTypes,
  verifyConfigIdentity,
} from "./publish.ts";

const exec = promisify(execFile);
const dockerEnv = { PATH: process.env.PATH };
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const indexType = "application/vnd.oci.image.index.v1+json";
const imageType = "application/vnd.oci.image.manifest.v1+json";
const stable = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;

function object(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid OCI response.");
  return Object.fromEntries(Object.entries(raw));
}

type Descriptor = { digest: string; mediaType: string; size: number };
function descriptor(raw: unknown): Descriptor {
  const entry = object(raw);
  if (
    typeof entry.digest !== "string" ||
    !digestPattern.test(entry.digest) ||
    typeof entry.size !== "number" ||
    !Number.isSafeInteger(entry.size) ||
    entry.size < 0 ||
    typeof entry.mediaType !== "string"
  )
    throw new Error("Invalid OCI descriptor.");
  return { digest: entry.digest, size: entry.size, mediaType: entry.mediaType };
}

function singleDescriptor(raw: unknown) {
  if (!Array.isArray(raw) || raw.length !== 1)
    throw new Error("Expected one OCI image for linux/amd64.");
  return descriptor(raw[0]);
}

type Manifest = { bytes: Uint8Array; digest: string; mediaType: string };
type Image = {
  repository: string;
  landing: string;
  tag: string;
  destination: string;
  authorization: string;
};

/** An OCI registry whose Authorization header is already set by trusted configuration.
 * Source substitutes the host-bound placeholder at egress. Docker never receives it. */
export function sourceRegistry(input: Image) {
  const registry = registryDestination(input);

  if (
    !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(input.repository) ||
    !stable.test(input.tag) ||
    !isFullGitObjectId(input.landing)
  )
    throw new Error("Invalid Source OCI publication identity.");
  const { origin, pathname } = registry;
  const image = registry.host + pathname;
  const endpoint = origin + "/v2" + pathname;
  const source = "https://source.tanstack.com/@" + input.repository;
  const candidate = "sha-" + input.landing;
  const request = (url: string | URL, options: RequestInit = {}) => {
    const headers = new Headers(options.headers);
    headers.set("authorization", input.authorization);
    return fetch(url, {
      ...options,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    }).catch(() => {
      throw new Error("Source OCI registry request failed.");
    });
  };

  const validateConfig = (bytes: Uint8Array, digest: string) => {
    if (hash(bytes) !== digest) throw new Error("Source OCI config digest mismatch.");
    verifyConfigIdentity(
      object(JSON.parse(Buffer.from(bytes).toString("utf8"))),
      source,
      input.landing,
      input.tag,
    );
  };

  const get = async (reference: string): Promise<Manifest | null> => {
    const response = await request(endpoint + "/manifests/" + reference, {
      headers: { accept: mediaTypes.join(", ") },
    });
    if (await missingSourceManifest(response)) return null;

    if (!response.ok)
      throw new Error("Source OCI manifest read failed (HTTP " + response.status + ").");
    const { bytes, digest, mediaType } = await readManifestBytes(response);

    if (!mediaTypes.includes(mediaType) || response.headers.get("docker-content-digest") !== digest)
      throw new Error("Invalid Source OCI manifest digest or type.");
    const configDigest = configDescriptor(object(JSON.parse(Buffer.from(bytes).toString("utf8"))));
    const config = await request(endpoint + "/blobs/" + configDigest);
    if (!config.ok) throw new Error("Source OCI config read failed (HTTP " + config.status + ").");
    validateConfig(new Uint8Array(await config.arrayBuffer()), configDigest);
    return { bytes, digest, mediaType };
  };
  const set = async (reference: string, manifest: Manifest) => {
    const response = await request(endpoint + "/manifests/" + reference, {
      method: "PUT",
      headers: { "content-type": manifest.mediaType },
      body: Buffer.from(manifest.bytes),
    });
    if (
      response.status !== 201 ||
      response.headers.get("docker-content-digest") !== manifest.digest
    )
      throw new Error("Source OCI manifest write was not confirmed.");
    if ((await get(reference))?.digest !== manifest.digest)
      throw new Error("Source OCI manifest readback differs.");
  };

  async function upload(directory: string, entry: Descriptor, recheck: () => Promise<void>) {
    const path = await verifiedBlob(directory, entry);

    const present = await request(endpoint + "/blobs/" + entry.digest, { method: "HEAD" });
    if (present.ok && present.headers.get("docker-content-digest") === entry.digest) return;
    if (present.status !== 404) throw new Error("Source OCI blob identity could not be verified.");
    await recheck();
    const started = await request(endpoint + "/blobs/uploads/", { method: "POST" });
    const location = started.headers.get("location");
    if (started.status !== 202 || !location)
      throw new Error("Source OCI blob upload could not start.");
    const url = uploadUrl(location, endpoint, pathname, origin, entry);

    await recheck();
    const saved = await request(url, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: await openAsBlob(path),
    });
    if (saved.status !== 201 || saved.headers.get("docker-content-digest") !== entry.digest)
      throw new Error("Source OCI blob upload was not confirmed.");
  }

  const existing = async () => {
    const version = await get(input.tag);
    if (version && (await get(candidate))?.digest !== version.digest)
      throw new Error("Conflicting Source OCI version or missing retained candidate.");
    return version?.digest ?? null;
  };
  return {
    image,
    existing,
    /** The caller must serialize writers and revalidate the protected landing before writes. */
    async publish(build: (directory: string) => Promise<void>, recheck: () => Promise<void>) {
      const found = await existing();
      if (found) return found;
      let retained = await get(candidate);
      if (!retained) {
        const buildCandidate = async () => {
          const directory = await mkdtemp(join(tmpdir(), "rolling-release-oci-"));
          try {
            await build(directory);
            const uploadLayout = async () => {
              let manifest = singleDescriptor(
                object(JSON.parse(await readFile(join(directory, "index.json"), "utf8"))).manifests,
              );
              const read = async (entry: Descriptor) => {
                const bytes = await readFile(
                  join(directory, "blobs", "sha256", entry.digest.slice(7)),
                );
                if (bytes.length !== entry.size || hash(bytes) !== entry.digest)
                  throw new Error("Source OCI layout digest or size mismatch.");
                return bytes;
              };
              if (manifest.mediaType === indexType)
                manifest = singleDescriptor(
                  object(JSON.parse((await read(manifest)).toString("utf8"))).manifests,
                );
              if (manifest.mediaType !== imageType)
                throw new Error("Source OCI layout must contain an image manifest.");
              const bytes = await read(manifest);
              const data = object(JSON.parse(bytes.toString("utf8")));
              const config = descriptor(data.config);
              if (data.schemaVersion !== 2 || !Array.isArray(data.layers))
                throw new Error("Invalid Source OCI image manifest.");
              validateConfig(await read(config), config.digest);
              for (const blob of [config, ...data.layers.map(descriptor)])
                await upload(directory, blob, recheck);
              return { manifest, bytes };
            };
            const { manifest, bytes } = await uploadLayout();

            await recheck();
            let candidateManifest = await get(candidate);
            if (candidateManifest && candidateManifest.digest !== manifest.digest)
              throw new Error("Conflicting Source OCI candidate.");
            if (!candidateManifest) {
              candidateManifest = { bytes, digest: manifest.digest, mediaType: manifest.mediaType };
              await set(candidate, candidateManifest);
            }
            return candidateManifest;
          } finally {
            await rm(directory, { recursive: true, force: true });
          }
        };
        retained = await buildCandidate();
      }
      await recheck();
      const published = await existing();
      if (published) {
        if (published !== retained.digest) throw new Error("Conflicting Source OCI version.");
        return published;
      }
      if ((await get(candidate))?.digest !== retained.digest)
        throw new Error("Source OCI candidate changed before publication.");
      await recheck();
      await set(input.tag, retained);
      if ((await existing()) !== retained.digest)
        throw new Error("Source OCI version digest was not confirmed.");
      return retained.digest;
    },
  };
}

export async function buildSourceImage(
  root: string,
  input: Pick<Image, "repository" | "landing" | "tag">,
  directory: string,
) {
  const work = await mkdtemp(join(tmpdir(), "rolling-release-oci-build-"));
  try {
    const { context, dockerfile } = await prepareBuildContext(root, work, input);

    const source = "https://source.tanstack.com/@" + input.repository;
    const version = input.tag.slice(1);
    await exec(
      "docker",
      [
        "buildx",
        "build",
        "--platform",
        "linux/amd64",
        "--network",
        "host",
        "--provenance=false",
        "--sbom=false",
        "--build-arg",
        "TOOL_VERSION=" + version,
        "--build-arg",
        "SOURCE_REVISION=" + input.landing,
        "--build-arg",
        "SOURCE_URL=" + source,
        "--label",
        "org.opencontainers.image.source=" + source,
        "--label",
        "org.opencontainers.image.revision=" + input.landing,
        "--label",
        "org.opencontainers.image.version=" + version,
        "--output",
        "type=oci,tar=false,dest=" + directory,
        "-f",
        join(context, dockerfile),
        context,
      ],
      { env: dockerEnv, maxBuffer: 8 * 1024 * 1024 },
    ).catch(() => {
      throw new Error(
        "Source OCI build failed. Check the protected Docker builder and build dependencies.",
      );
    });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
function registryDestination(input: Image) {
  const registry = URL.parse(input.destination);
  if (
    !registry ||
    (registry.protocol !== "https:" &&
      !(registry.protocol === "http:" && registry.hostname === "127.0.0.1")) ||
    hasRegistryExtras(registry) ||
    !/^\/[a-z0-9]+(?:(?:[._/]|__|-+)[a-z0-9]+)*$/u.test(registry.pathname) ||
    !input.authorization.trim() ||
    /[\r\n]/u.test(input.authorization)
  )
    throw new Error(
      "Source OCI publishing requires an explicit registry repository and authorization.",
    );
  return registry;
}
function hasRegistryExtras(registry: URL) {
  return Boolean(registry.username || registry.password || registry.search || registry.hash);
}
async function missingSourceManifest(response: Response) {
  if (response.status === 404) {
    const data = object(await response.json());
    if (
      Array.isArray(data.errors) &&
      data.errors.length &&
      data.errors.every((error) =>
        ["MANIFEST_UNKNOWN", "NAME_UNKNOWN"].includes(String(object(error).code)),
      )
    )
      return true;
  }
  return false;
}
function uploadUrl(
  location: string,
  endpoint: string,
  pathname: string,
  origin: string,
  entry: Descriptor,
) {
  const url = new URL(location, endpoint);
  const base = pathname + "/blobs/uploads/";
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    !url.pathname.startsWith("/v2" + base)
  )
    throw new Error("Source OCI registry returned an untrusted upload URL.");
  url.searchParams.set("digest", entry.digest);
  return url;
}
async function prepareBuildContext(root: string, work: string, input: Pick<Image, "landing">) {
  const context = join(work, "context");
  await mkdir(context);
  const archive = await exec("git", ["archive", "--format=tar", input.landing], {
    cwd: root,
    env: gitEnvironment(),
    encoding: "buffer",
    maxBuffer: 128 * 1024 * 1024,
  });
  const dockerfile = await unpackImageContext(work, context, archive.stdout);
  return { context, dockerfile };
}
async function verifiedBlob(directory: string, entry: Descriptor) {
  const path = join(directory, "blobs", "sha256", entry.digest.slice(7));
  if ((await stat(path)).size !== entry.size) throw new Error("Source OCI blob size mismatch.");
  const hashStream = createHash("sha256");
  for await (const chunk of createReadStream(path)) hashStream.update(chunk);
  if ("sha256:" + hashStream.digest("hex") !== entry.digest)
    throw new Error("Source OCI blob digest mismatch.");
  return path;
}
