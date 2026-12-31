import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile, readFile } from "node:fs/promises";
import test from "node:test";
import { proposalFixture, repository } from "./helpers/proposal-fixture.ts";
import { runCli } from "../src/cli/run.ts";
import { createPlanPorts } from "../src/cli/compose.ts";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { planRelease } from "../src/application/plan-release.ts";

for (const objectFormat of ["sha1", "sha256"] as const)
  void test(
    objectFormat + " reviewed Source originals survive branch deletion and reject substitutions",
    async () => {
      const f = await proposalFixture({ versions: false, objectFormat });
      try {
        const git = f.git;
        const head = git("rev-parse", "HEAD"),
          base = git("rev-parse", "HEAD^"),
          tree = git("rev-parse", "HEAD^{tree}");
        const commit = {
          sha: head,
          title: git("show", "-s", "--format=%s", head),
          message: git("show", "-s", "--format=%B", head),
          author: {
            name: git("show", "-s", "--format=%an", head),
            email: git("show", "-s", "--format=%ae", head),
          },
          parents: [base],
          tree,
        };
        const pr = {
          number: 41,
          state: "open",
          draft: false,
          author: "alice",
          title: "mutable",
          body: "ignored",
          base: "main",
          baseSha: base,
          head: "feature-export",
          headRepo: repository,
          headSha: head,
          mergeCommitSha: null,
          mergedAt: null,
          mergedBy: null,
        };
        let moved = false;
        const fetcher: typeof fetch = async (input) => {
          const url = input instanceof Request ? input.url : input.toString();
          if (url.endsWith("/pulls/41"))
            return Response.json({ ...pr, headSha: moved ? base : head });
          if (url.endsWith("/commits/" + head)) return Response.json(commit);
          if (url.endsWith("/pulls/41/commits"))
            return Response.json({
              baseSha: base,
              headSha: head,
              mergeBaseSha: base,
              available: true,
              unavailable: null,
              tooLarge: null,
              commitsTruncated: false,
              commits: [commit],
              next: null,
            });
          throw Error("unexpected read");
        };
        let bytes = "";
        const capture = () =>
          runCli(["capture-source", repository, "41", base, head], {
            cwd: f.root,
            fetch: fetcher,
            env: {},
            stdout: (s) => {
              bytes += s;
            },
            stderr: () => {},
          });
        assert.equal(await capture(), 0);
        const path = f.evidencePath + ".receipt";
        await writeFile(path, bytes);
        const digest = createHash("sha256").update(bytes).digest("hex");
        const env = { ROLLING_RELEASE_SOURCE_CAPTURES: JSON.stringify([{ path, sha256: digest }]) };
        moved = true;
        assert.equal(await capture(), 1);
        // Native squash on an independent main commit, with the original absent locally.
        const source = git("commit-tree", tree, "-p", base, "-m", "custom landing");
        git("update-ref", "refs/heads/main", source, head);
        const observed = JSON.parse(await readFile(f.evidencePath, "utf8"));
        observed.source = source;
        observed.producer = source;
        observed.pullRequests[0].landings = [source];
        observed.pullRequests[0].head.ref = pr.head;
        observed.pullRequests[0].originalCommits[0].author = pr.author;
        await writeFile(f.evidencePath, JSON.stringify(observed));
        const cold = join(f.outputParent, "cold");
        execFileSync("git", [
          "clone",
          "-q",
          "--no-local",
          "--single-branch",
          "--branch",
          "main",
          f.root,
          cold,
        ]);
        execFileSync("git", [
          "-C",
          cold,
          "remote",
          "set-url",
          "origin",
          "https://source.tanstack.com/@" + repository,
        ]);
        const run = (environment: NodeJS.ProcessEnv) =>
          planRelease(createPlanPorts(cold, repository, f.evidencePath, environment));
        assert.equal((await run({})).blockers[0]?.code, "MISSING_ORIGINAL_EVIDENCE");

        const ok = await run(env);
        assert.equal(ok.status, "planned", JSON.stringify(ok.blockers));
        assert.equal((await run(env)).digest, ok.digest);
        await writeFile(path, bytes + " ");
        assert.equal((await run(env)).status, "blocked");
      } finally {
        await f.cleanup();
      }
    },
  );
