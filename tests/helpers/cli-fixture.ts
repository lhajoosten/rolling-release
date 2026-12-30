import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const pin = "a".repeat(40);
export const repository = "acme/widget";
export const providerRepository = "lhajoosten/rolling-release";
const lockTree = "d".repeat(40);

function gitEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const key of Object.keys(environment))
    if (key.startsWith("GIT_AUTHOR_") || key.startsWith("GIT_COMMITTER_")) delete environment[key];
  return environment;
}

export async function fixtureRepository() {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-cli-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: gitEnvironment(),
    }).trim();

  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("remote", "add", "origin", `https://source.tanstack.com/@${repository}`);

  await mkdir(join(root, ".rolling-release"), { recursive: true });
  await mkdir(join(root, ".source", "workflows"), { recursive: true });
  await writeFile(join(root, ".rolling-release", "config.json"), '{"publishImage":false}\n');
  await writeFile(join(root, "package.json"), '{"name":"widget","version":"0.1.0"}\n');
  await writeFile(
    join(root, ".source", "workflows", "rolling-release.ts"),
    `import { rollingRelease } from "src:${providerRepository}@${pin}/.source/rolling-release.ts";\nexport default rollingRelease();\n`,
  );

  await writeFile(
    join(root, ".source", "src.lock"),
    JSON.stringify({
      version: 1,
      imports: {
        [`${providerRepository}@${pin}`]: {
          commit: pin,
          tree: lockTree,
          hash: "sha256:" + "e".repeat(64),
        },
      },
    }),
  );

  git("add", ".");
  git("commit", "-m", "chore(fixture): seed release repository");
  git("tag", "v0.1.0");
  const headSha = git("rev-parse", "HEAD");

  return {
    root,
    headSha,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
    },
    git,
  };
}

export async function fixtureSourceServer() {
  const requests: { method: string; url: string; authorization: string | null }[] = [];
  const metadata = {
    id: "repo-id",
    owner: "acme",
    name: "widget",
    visibility: "public",
    objectFormat: "sha1",
    defaultBranch: "main",
    archived: false,
    viewerCanAdminister: true,
    branches: ["main", "release/next"],
  };

  const branchRules = [
    {
      pattern: "main",
      requirePull: true,
      requiredChecks: ["hidden:lint-gate/scan"],
      requireUpToDate: true,
      skippedCountsAsPassed: false,
      requiredApprovals: 0,
      requireCodeOwnerApproval: false,
      dismissStaleApprovals: true,
      requireLinearHistory: true,
      requireConversationResolution: false,
    },
  ];

  const server = createServer((request, response) => {
    requests.push({
      method: request.method ?? "",
      url: request.url ?? "",
      authorization: request.headers.authorization ?? null,
    });

    const send = (value: unknown) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
      return undefined;
    };

    const path = request.url ?? "";

    if (path === `/api/v1/repos/${repository}`) return send(metadata);
    if (path === `/api/v1/repos/${repository}/ci/rules`) return send(branchRules);
    if (path === `/api/v1/repos/${repository}/tag-rules`) return send([{ pattern: "v*" }]);

    if (path === `/api/v1/repos/${repository}/releases?limit=100`)
      return send({ releases: [], next: null });

    if (path === `/api/v1/repos/${repository}/commits/${pin}`)
      return send({ sha: pin, tree: lockTree });
    if (path === `/api/v1/repos/${providerRepository}/commits/${pin}`)
      return send({ sha: pin, tree: lockTree });

    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not found" }));

    return undefined;
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  const address = server.address();
  assert.ok(address !== null && typeof address === "object");

  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/`;

  return {
    baseUrl,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export function sourceEnvironment(baseUrl: string, headSha: string): NodeJS.ProcessEnv {
  return {
    TSS_FORGE_URL: baseUrl,
    TSS_TOKEN: "fixture-token",
    TSS_REPO: repository,
    TSS_ACTOR: "lhajoosten",
    TANSTACK_SOURCE_JOB_ID: "fixture-job",
    TANSTACK_SOURCE_REPOSITORY: repository,
    TANSTACK_SOURCE_REF: "refs/heads/main",
    TANSTACK_SOURCE_SHA: headSha,
    TANSTACK_SOURCE_EVENT: "push",
    ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/main",
    ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "protected",
    ROLLING_RELEASE_SOURCE_CONTEXT_PROTECTED_INVOCATION: "true",
  };
}
