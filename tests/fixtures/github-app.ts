import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { ExecFileOptions } from "node:child_process";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { InstallationAuth } from "../../src/app/authentication.ts";
import { Deliveries } from "../../src/app/deliveries.ts";
import { runMerge } from "../../src/app/runner.ts";
import { acceptWebhook } from "../../src/app/server.ts";
import { runReleaseOperation } from "../../src/app/worker.ts";
import { Remote } from "../../src/controller/remote.ts";

interface Repository {
  id: number;
  full_name: string;
}

async function fixtureProcess(
  source: string,
  file: string,
  args: string[],
  options: ExecFileOptions,
) {
  if (file === "git") {
    const destination = args.at(-1);
    assert.ok(destination);
    execFileSync("git", ["clone", "--quiet", "--shared", "--no-checkout", source, destination]);
    return;
  }
  assert.equal(file, process.execPath);
  const { cwd, env } = options;
  assert.ok(typeof cwd === "string");
  assert.ok(env?.GITHUB_REPOSITORY && env.GITHUB_TOKEN && env.ROLLING_RELEASE_BOT);
  const previous = process.env;
  process.env = { ...previous, ...env };
  try {
    await runReleaseOperation(
      args[1],
      cwd,
      new Remote(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN, env.ROLLING_RELEASE_BOT),
    );
  } finally {
    process.env = previous;
  }
}

export function webhookFixture(root: string, repo: Repository, bot: string, producer: string) {
  const deliveries = new Deliveries(join(root, "app.sqlite"));
  const secret = "integration-fixture";
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const auth = new InstallationAuth("99", privateKey);
  const allow = new Set([repo.id]);

  async function deliver(id: string, pull: Record<string, unknown>, expectedStatus = 202) {
    const raw = Buffer.from(
      JSON.stringify({
        action: "closed",
        repository: { ...repo, default_branch: "main" },
        installation: { id: 55 },
        pull_request: pull,
      }),
    );
    const signature = createHmac("sha256", secret).update(raw).digest("hex");
    const status = acceptWebhook(
      raw,
      {
        "x-hub-signature-256": "sha256=" + signature,
        "x-github-delivery": id,
        "x-github-event": "pull_request",
      },
      { secret, allow, accept: (key, merge) => deliveries.save(key, merge) },
    );
    assert.equal(status, expectedStatus);
    const delivery = deliveries.next();
    if (!delivery) return;
    try {
      await runMerge(
        delivery.merge,
        { auth, bot, producer, catalog: root },
        (file, args, options) => fixtureProcess(root, file, args, options),
      );
    } catch (error) {
      deliveries.finish(delivery.id, "failed");
      throw error;
    }
    deliveries.finish(delivery.id, "done");
  }
  return { deliver, close: () => deliveries.close() };
}
