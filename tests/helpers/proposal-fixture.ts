import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCli } from "../../src/cli/run.ts";

export const repository = "acme/widget";
export const date = "2026-12-30";

export interface FixtureOptions {
  readonly subject?: string;
  readonly versions?: boolean;
  readonly crlf?: boolean;
  readonly executable?: boolean;
  readonly attributes?: boolean;
  readonly symlink?: boolean;
  readonly divergent?: boolean;
  readonly objectFormat?: "sha1" | "sha256";
  readonly config?: string;
  readonly files?: readonly (readonly [string, string])[];
  readonly setup?: (root: string) => Promise<void>;
}

export interface ProposalFixture {
  readonly root: string;
  readonly outputParent: string;
  readonly evidencePath: string;
  readonly source: string;
  readonly git: (...args: string[]) => string;
  readonly cleanup: () => Promise<void>;
}

export interface ProposalRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly errors: string;
  readonly outputPath: string;
}

function gitEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const key of Object.keys(environment))
    if (key.startsWith("GIT_AUTHOR_") || key.startsWith("GIT_COMMITTER_")) delete environment[key];
  return environment;
}

async function write(root: string, path: string, content: string): Promise<void> {
  const target = join(root, ...path.split("/"));
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

export async function proposalFixture(options: FixtureOptions = {}): Promise<ProposalFixture> {
  const root = await mkdtemp(join(tmpdir(), "rolling-release-proposal-"));
  const outputParent = await mkdtemp(join(tmpdir(), "rolling-release-output-"));
  const eol = options.crlf === true ? "\r\n" : "\n";
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: gitEnvironment(),
    }).trim();
  const initArgs = ["init", "-b", "main"];
  if (options.objectFormat === "sha256") initArgs.push("--object-format=sha256");
  git(...initArgs);
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("remote", "add", "origin", `https://source.tanstack.com/@${repository}`);
  await mkdir(join(root, ".rolling-release"), { recursive: true });
  await writeFile(join(root, ".rolling-release", "config.json"), options.config ?? "{}\n", "utf8");
  if (options.versions !== false) {
    await writeFile(
      join(root, "package.json"),
      `{"name":"widget","version":"1.2.3"}${eol}`,
      "utf8",
    );
    await writeFile(
      join(root, "package-lock.json"),
      `${JSON.stringify(
        {
          name: "widget",
          version: "1.2.3",
          lockfileVersion: 3,
          requires: true,
          packages: { "": { name: "widget", version: "1.2.3" } },
        },
        null,
        2,
      ).replaceAll("\n", eol)}${eol}`,
      "utf8",
    );
    if (options.executable === true) await chmod(join(root, "package.json"), 0o755);
  }
  await writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## v1.2.3\n\n- old\n", "utf8");
  if (options.executable === true) {
    await mkdir(join(root, "tools"), { recursive: true });
    await writeFile(join(root, "tools", "run.sh"), "#!/bin/sh\necho fixture\n", "utf8");
    await chmod(join(root, "tools", "run.sh"), 0o755);
  }
  for (const [path, content] of options.files ?? []) await write(root, path, content);
  if (options.setup !== undefined) await options.setup(root);
  if (options.symlink === true)
    await symlink(
      options.versions === false ? "CHANGELOG.md" : "package.json",
      join(root, "linked.json"),
    );
  git("add", ".");
  if (options.attributes === true) {
    await writeFile(join(root, ".gitattributes"), "* text=auto eol=lf\n", "utf8");
    git("add", ".gitattributes");
  }
  git("commit", "-m", "chore: baseline");
  const baseline = git("rev-parse", "HEAD");
  git("tag", "v1.2.3", baseline);
  if (options.divergent === true) {
    await writeFile(
      join(root, "package.json"),
      `{"name":"widget","version":"1.2.2"}${eol}`,
      "utf8",
    );
    git("add", "package.json");
    git("commit", "-m", options.subject ?? "feat(export): add CSV export");
  } else {
    git("commit", "--allow-empty", "-m", options.subject ?? "feat(export): add CSV export");
  }
  const source = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const evidencePath = join(root, "plan-evidence.json");
  await writeFile(
    evidencePath,
    `${JSON.stringify(
      {
        schema: 1,
        repository,
        provider: "source",
        releaseBranch: "main",
        producer: source,
        source,
        date,
        publishedReleases: [
          { tag: "v1.2.3", targetOid: baseline, draft: false, prerelease: false },
        ],
        pullRequests: [
          {
            number: 41,
            state: "merged",
            commitCount: 1,
            base: { repository, ref: "main", sha: baseline },
            head: { repository, ref: "feature-export", sha: source, tree },
            landingKind: "squash",
            landings: [source],
            originalCommits: [
              {
                sha: source,
                subject: options.subject ?? "feat(export): add CSV export",
                author: "alice",
                gitAuthor: { name: "Fixture", email: "fixture@example.invalid" },
                parents: [baseline],
                tree,
                corroboration: { kind: "local-git" },
              },
            ],
            requiredAction: null,
          },
        ],
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return {
    root,
    outputParent,
    evidencePath,
    source,
    git,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
      await rm(outputParent, { recursive: true, force: true });
    },
  };
}

export async function runProposal(
  fixture: ProposalFixture,
  outputName: string,
  evidencePath = fixture.evidencePath,
  environment: NodeJS.ProcessEnv = { ...process.env },
): Promise<ProposalRunResult> {
  const output = join(fixture.outputParent, outputName);
  const outputText: string[] = [];
  const errorText: string[] = [];
  const exitCode = await runCli(
    [
      "propose",
      "--json",
      "--repository",
      repository,
      "--evidence",
      evidencePath,
      "--output",
      output,
    ],
    {
      cwd: fixture.root,
      env: environment,
      stdout: (text) => outputText.push(text),
      stderr: (text) => errorText.push(text),
    },
  );
  return {
    exitCode,
    stdout: outputText.join(""),
    errors: errorText.join(""),
    outputPath: output,
  };
}

export function blockedCode(result: { readonly stdout: string }): string {
  const value = JSON.parse(result.stdout);
  assert.equal(value.status, "blocked");
  return value.blockers[0].code;
}
