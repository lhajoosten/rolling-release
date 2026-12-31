import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    from: { type: "string" },
    to: { type: "string" },
    "allow-scopes": { type: "boolean" },
  },
});

if (!values.from || !values.to) {
  throw new Error("Usage: pnpm check:commit-range --from <base> --to <head>");
}

function git(args: readonly string[]): string {
  return execFileSync(
    "git",
    ["--no-replace-objects", "--no-pager", "--no-optional-locks", ...args],
    {
      encoding: "utf8",
      timeout: 10_000,
    },
  ).trim();
}

if (git(["rev-parse", "--is-shallow-repository"]) === "true") {
  throw new Error("Commit-range checks require full history; fetch with fetch-depth: 0.");
}

git(["merge-base", "--", values.from, values.to]);

// Commitlint's pinned Git client silently drops --git-log-args=--no-merges.
// Filter by parent count in Git before validating each subject.
const commits = git([
  "rev-list",
  "--no-merges",
  "--end-of-options",
  `${values.from}..${values.to}`,
  "--",
]);
const cli = fileURLToPath(import.meta.resolve("@commitlint/cli/cli.js"));
const config = fileURLToPath(
  new URL(
    values["allow-scopes"] ? "../commitlint.main.config.mjs" : "../commitlint.config.mjs",
    import.meta.url,
  ),
);

// This exact README repair precedes the scope-policy transition at f59cd45.
// The full object ID binds its original parent, tree and message. Never select
// a policy by message, timestamp, branch name or a file from the commit.
const repair = "4404f6477f7b34aef7733ca05b3417bd057f135c";
const historical = fileURLToPath(new URL("../commitlint.v1.config.mjs", import.meta.url));

for (const sha of commits.split("\n").filter(Boolean)) {
  const message = git(["show", "--no-patch", "--format=%B", sha, "--"]);
  const policy = sha === repair ? historical : config;
  console.log(`Validating commit ${sha}${sha === repair ? " under the V1 scope rule" : ""}`);

  const result = spawnSync(process.execPath, [cli, "--config", policy], {
    input: message,
    stdio: ["pipe", "inherit", "inherit"],
    timeout: 10_000,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const subject = message.split("\n", 1)[0] ?? "";
    console.error(
      "Invalid subject at " +
        sha +
        " " +
        JSON.stringify(subject) +
        ". Use type(scope): imperative summary, optionally ! before the colon. Keep the body empty by default.",
    );
    process.exitCode = 1;
  }
}
