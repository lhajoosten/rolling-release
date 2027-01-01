import assert from "node:assert/strict";
import test from "node:test";
import {
  createAzureReleasePublicationPort,
  createAzureUniversalPackageTransport,
} from "../src/adapters/ado/universal-release.ts";
import type { AzurePublicationOptions } from "../src/adapters/ado/universal-release.ts";
import type { ReleaseReleaseRequest } from "../src/ports/publication.ts";

const org = "acme",
  project = "rr-v2-qualification",
  projectId = "00000000-0000-4000-8000-000000000002",
  repositoryId = "00000000-0000-4000-8000-000000000003",
  feedId = "00000000-0000-4000-8000-000000000004",
  buildId = "00000000-0000-4000-8000-000000000001",
  repository = "acme/rr-v2-qualification/rr-v2-qualification",
  target = "a".repeat(40);
void test("A permanently reserved but unreadable receipt version fails closed without another publish", async () => {
  let publishCalls = 0,
    downloadCalls = 0;
  const fetcher: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("_apis/connectionData"))
      return Response.json({ authenticatedUser: { id: buildId } });
    if (url.includes("/_apis/git/repositories/") && url.includes("/refs?"))
      return Response.json({
        count: 1,
        value: [{ name: "refs/tags/v2.0.0", objectId: target, peeledObjectId: target }],
      });
    return Response.json({
      count: 1,
      value: [
        { name: "rolling-release-release", versions: [{ version: "2.0.0", isDeleted: true }] },
      ],
    });
  };
  const options: AzurePublicationOptions = {
    organization: org,
    project,
    projectId,
    repositoryId,
    repository,
    feedId,
    packageName: "rolling-release-release",
    expectedBuildServiceId: buildId,
    accessToken: "test-only",
    fetch: fetcher,
  };
  const transport = createAzureUniversalPackageTransport(options, {
    fetch: fetcher,
    runner: {
      run: async (args) => {
        if (args.includes("download")) downloadCalls++;
        if (args.includes("publish")) publishCalls++;
        return false;
      },
    },
  });
  const publication = createAzureReleasePublicationPort({ ...options, packages: transport });
  const request: ReleaseReleaseRequest = {
    repository,
    tag: "v2.0.0",
    name: "v2.0.0",
    body: "Reviewed notes\n",
    targetOid: target,
    expectedReleaseId: "proposal-1",
    idempotencyKey: "sha256:" + "2".repeat(64),
  };
  assert.equal((await publication.observeRelease({ repository, tag: "v2.0.0" })).state, "unknown");
  assert.equal((await publication.publishRelease(request)).status, "lost");
  assert.ok(downloadCalls > 0);
  assert.equal(publishCalls, 0);
});
