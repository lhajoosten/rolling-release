import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { InstallationAuth } from "../src/app/authentication.ts";
import { Deliveries } from "../src/app/deliveries.ts";
import { releaseRoute } from "../src/app/runner.ts";
import { acceptWebhook } from "../src/app/server.ts";
import type { Merge } from "../src/app/webhook.ts";
import { Remote } from "../src/controller/remote.ts";

const secret = "synthetic-webhook-secret";
const delivery = "afc87e29-c5d3-4358-b877-328060d82230";
const repo = { id: 33, full_name: "sample/consumer", default_branch: "main" };
const landing = "a".repeat(40);
const bot = "test-release[bot]";
const merge: Merge = {
  repository: repo.full_name,
  repositoryId: repo.id,
  installationId: 55,
  pullNumber: 8,
  landing,
};
const payload = {
  action: "closed",
  repository: repo,
  installation: { id: merge.installationId },
  pull_request: {
    number: merge.pullNumber,
    merged: true,
    merge_commit_sha: landing,
    base: { ref: "main", repo },
  },
};

function submit(event: unknown, accept: (id: string, value: Merge) => void, allow = new Set([33])) {
  const raw = Buffer.from(JSON.stringify(event));
  const signature = createHmac("sha256", secret).update(raw).digest("hex");
  return acceptWebhook(
    raw,
    {
      "x-hub-signature-256": "sha256=" + signature,
      "x-github-delivery": delivery,
      "x-github-event": "pull_request",
    },
    { secret, accept, allow },
  );
}

const deny = () => assert.fail("Unexpected queued operation");

void test("only a signed enabled merge into the repository's main enters the queue", () => {
  const enqueue = (id: string, value: Merge) => {
    assert.equal(id, delivery);
    assert.deepEqual(value, merge);
  };
  assert.equal(submit(payload, enqueue), 202);
  assert.equal(submit(payload, deny, new Set()), 204);
  assert.equal(submit({ ...payload, action: "opened" }, deny), 204);
  assert.equal(submit({ ...payload, installation: null }, deny), 400);
  assert.equal(
    submit({ ...payload, pull_request: { ...payload.pull_request, merged: false } }, deny),
    204,
  );
  assert.equal(
    submit(
      {
        ...payload,
        pull_request: { ...payload.pull_request, base: { ref: "main", repo: { id: 900 } } },
      },
      deny,
    ),
    400,
  );
  assert.equal(
    acceptWebhook(
      Buffer.from(JSON.stringify(payload)),
      {
        "x-hub-signature-256": "sha256=" + "a".repeat(64),
        "x-github-event": "pull_request",
        "x-github-delivery": delivery,
      },
      { secret, accept: deny, allow: new Set([33]) },
    ),
    401,
  );
});

void test("accepted jobs survive restarts, deduplicate deliveries, and can retry a partial release", async () => {
  const temp = await mkdtemp(join(tmpdir(), "rolling-app-inbox-"));
  const file = join(temp, "jobs.sqlite");
  try {
    const first = new Deliveries(file);
    first.save(delivery, merge);
    first.close();

    const worker = new Deliveries(file);
    try {
      worker.save(delivery, merge);
      assert.deepEqual(worker.next(), { id: delivery, merge });
      worker.finish(delivery, "failed");
      assert.equal(worker.next(), null);
      worker.save("replay", merge);
      assert.equal(worker.next(), null);
      worker.save(delivery, merge);
      assert.deepEqual(worker.next(), { id: delivery, merge });
      worker.finish(delivery, "done");
      worker.save(delivery, merge);
      assert.equal(worker.next(), null);
    } finally {
      worker.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

class FixtureRemote extends Remote {
  protectedMain = true;
  pull = {
    ...payload.pull_request,
    state: "closed",
    head: { ref: "feat/something", repo },
    user: { login: "alice", type: "User" },
    merged_by: { login: "maintainer", type: "User" },
  };

  constructor() {
    super(repo.full_name, "fixture", bot);
  }

  override async request(path: string) {
    await Promise.resolve();
    if (path === "branches/main") return { protected: this.protectedMain };
    assert.equal(path, "pulls/8");
    return this.pull;
  }
}

void test("release routing rechecks branch protection, exact merge, App ownership and a human merge", async () => {
  const remote = new FixtureRemote();
  assert.equal(await releaseRoute(remote, merge), "propose");
  remote.pull.head.ref = "release/next";
  assert.equal(await releaseRoute(remote, merge), "propose");
  remote.pull.user = { login: bot, type: "Bot" };
  assert.equal(await releaseRoute(remote, merge), "release");
  remote.pull.merged_by.type = "Bot";
  await assert.rejects(releaseRoute(remote, merge), /maintainer/);
  remote.pull.merge_commit_sha = "b".repeat(40);
  await assert.rejects(releaseRoute(remote, merge), /does not match/);
  remote.protectedMain = false;
  await assert.rejects(releaseRoute(remote, merge), /protected main/);
});

void test("uses a signed App JWT to mint and revoke a single-repository token even on failure", async () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const token = "ghs_synthetic_installation_access_token";
  let revoked = false;
  const auth = new InstallationAuth("99", keys.privateKey, async (url, request) => {
    const header = new Headers(request?.headers).get("authorization");
    if (request?.method === "DELETE") {
      assert.equal(url, "https://api.github.com/installation/token");
      assert.equal(header, "Bearer " + token);
      revoked = true;
      return new Response(null, { status: 204 });
    }
    assert.equal(url, "https://api.github.com/app/installations/55/access_tokens");
    const [encoding, jwtPayload, signature] = (header ?? "").slice(7).split(".");
    assert.ok(encoding && jwtPayload && signature);
    assert.equal(
      verify(
        "RSA-SHA256",
        Buffer.from(encoding + "." + jwtPayload),
        keys.publicKey,
        Buffer.from(signature, "base64url"),
      ),
      true,
    );
    assert.match(Buffer.from(jwtPayload, "base64url").toString("utf8"), /"iss":"99"/u);
    assert.equal(
      request?.body,
      JSON.stringify({
        repository_ids: [33],
        permissions: { contents: "write", pull_requests: "read" },
      }),
    );
    return Response.json({ token }, { status: 201 });
  });
  await assert.rejects(
    auth.withToken(merge, "write", "read", (value) => {
      assert.equal(value, token);
      return Promise.reject(new Error("fixture operation failed"));
    }),
    /fixture operation failed/,
  );
  assert.equal(revoked, true);
});
