import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parse, parseDocument } from "yaml";

void test("release workflows use a reviewed runtime and immutable external actions", async () => {
  for (const name of [
    "release-propose",
    "release-promote",
    "release-publish",
    "changelog-backfill",
  ]) {
    const source = await readFile(
      new URL(`../.github/workflows/${name}.yaml`, import.meta.url),
      "utf8",
    );
    assert.match(source, /ref: \$\{\{ job\.workflow_sha \}\}/u);
    assert.match(source, /persist-credentials: false/u);
    assert.match(source, /pnpm install --frozen-lockfile --ignore-scripts/u);
    assert.ok(
      source.indexOf("Install and build trusted runtime") <
        source.indexOf("Mint scoped repository token"),
    );
    for (const line of source.matchAll(/^\s+uses:\s+([^\s#]+)/gmu))
      assert.match(line[1] ?? "", /@[a-f0-9]{40}$/u);
    assert.ok(parse(source));
  }
});

void test("manual proposal dispatch uses the read-only preview and backfill requires dispatch", async () => {
  const proposal = await readFile(
    new URL("../.github/workflows/release-propose.yaml", import.meta.url),
    "utf8",
  );
  assert.match(proposal, /if: github\.event_name != 'workflow_dispatch'/u);
  assert.match(proposal, /cli\.js" preview/u);
  const backfill = await readFile(
    new URL("../.github/workflows/changelog-backfill.yaml", import.meta.url),
    "utf8",
  );
  assert.match(backfill, /github\.event_name == 'workflow_dispatch'/u);
});

void test("release events queue without replacing pending runs and use scoped callers", async () => {
  for (const name of [
    "release-propose",
    "release-promote",
    "release-publish",
    "changelog-backfill",
  ]) {
    const source = await readFile(
      new URL(`../.github/workflows/${name}.yaml`, import.meta.url),
      "utf8",
    );
    assert.match(source, /queue: max/u);
    assert.match(source, /\$GITHUB_WORKSPACE\/tool\/dist\/src\/cli\.js/u);
  }
  const caller = await readFile(
    new URL("../.github/workflows/release-cycle.yaml", import.meta.url),
    "utf8",
  );
  assert.match(caller, /needs: publish/u);
  assert.match(caller, /refresh: true/u);
  assert.match(caller, /inputs.write-enabled/u);
  assert.match(caller, /permissions:\n\s+contents: read\n\s+pull-requests: read/u);
});

void test("provider-only release and image gates use the exact landing while consumer quality is reusable", async () => {
  const promote = await readFile(
    new URL("../.github/workflows/release-promote.yaml", import.meta.url),
    "utf8",
  );
  assert.match(promote, /head_sha=\$LANDING_SHA/u);
  assert.match(promote, /github\.repository_id == '1449550207'/u);
  const quality = await readFile(
    new URL("../.github/workflows/release-quality.yaml", import.meta.url),
    "utf8",
  );
  assert.match(quality, /workflow_call:/u);
  assert.match(quality, /job\.workflow_sha/u);
  assert.match(quality, /ROLLING_RELEASE_START_SHA/u);
  assert.match(quality, /check-proposal/u);
  const proposal = parseDocument(quality);
  assert.doesNotMatch(String(proposal.getIn(["jobs", "proposal", "if"])), /user\.login/u);
  assert.match(
    quality,
    /ROLLING_RELEASE_BOT: \$\{\{ inputs\.bot \|\| vars\.ROLLING_RELEASE_BOT \}\}/u,
  );
});

void test("provider PR workflows report all three checks required by main", async () => {
  for (const [file, names] of [
    ["release-quality.yaml", ["verify", "container"]],
    ["pr-metadata.yml", ["metadata"]],
  ] as const) {
    const source = await readFile(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
    const workflow = parseDocument(source);
    assert.deepEqual(workflow.errors, []);
    for (const name of names) {
      assert.ok(workflow.hasIn(["jobs", name]), `Missing required job ${name}`);
      assert.equal(workflow.getIn(["jobs", name, "name"]) ?? name, name);
    }
    assert.ok(workflow.hasIn(["on", "pull_request"]), `Missing pull_request trigger in ${file}`);
    if (file === "pr-metadata.yml") {
      assert.equal(workflow.hasIn(["on", "pull_request_target"]), false);
      assert.equal(
        workflow.getIn(["jobs", "metadata", "steps", 0, "with", "ref"]),
        "${{ github.event.pull_request.base.sha }}",
      );
      assert.equal(workflow.getIn(["permissions", "contents"]), "read");
    }
  }
});

void test("consumer caller delegates routing and keeps proposal checks read-only", async () => {
  const caller = parseDocument(
    await readFile(new URL("../examples/release-cycle.yaml", import.meta.url), "utf8"),
  );
  assert.deepEqual(caller.errors, []);
  assert.ok(caller.hasIn(["on", "workflow_dispatch", "inputs", "retry-pr"]));
  assert.ok(caller.hasIn(["on", "pull_request"]));
  assert.equal(caller.getIn(["on", "push", "branches", 0]), "main");
  assert.equal(caller.hasIn(["on", "pull_request_target"]), false);
  assert.equal(caller.getIn(["jobs", "proposal-check", "permissions", "contents"]), "read");
  assert.equal(caller.hasIn(["jobs", "proposal-check", "secrets"]), false);
  assert.match(
    String(caller.getIn(["jobs", "release", "uses"])),
    /release-cycle\.yaml@consumer-v1$/u,
  );
  const provider = parseDocument(
    await readFile(new URL("../.github/workflows/release-cycle.yaml", import.meta.url), "utf8"),
  );
  assert.deepEqual(provider.errors, []);
  const classify = provider.getIn(["jobs", "classify-push", "if"]);
  assert.match(String(classify), /github\.ref_protected/u);
  assert.match(String(classify), /inputs\.write-enabled != 'false'/u);
  assert.equal(provider.getIn(["permissions", "pull-requests"]), "read");
  assert.equal(provider.hasIn(["jobs", "classify-push", "secrets"]), false);
  for (const job of ["propose", "promote"]) {
    assert.equal(provider.getIn(["jobs", job, "needs"]), "classify-push");
    assert.ok(
      String(provider.getIn(["jobs", job, "if"])).includes(
        `needs.classify-push.outputs.kind == '${job}'`,
      ),
    );
  }
  assert.match(String(provider.getIn(["jobs", "propose", "if"])), /inputs\.retry-pr == ''/u);
  assert.match(
    String(provider.getIn(["jobs", "promote", "if"])),
    /github\.ref == 'refs\/heads\/main'/u,
  );
  for (const job of ["promote", "publish", "refresh"])
    assert.equal(provider.getIn(["jobs", job, "with", "retry-pr"]), "${{ inputs.retry-pr }}");
  assert.match(
    String(provider.getIn(["jobs", "refresh", "if"])),
    /needs\.publish\.result == 'success'/u,
  );
});

void test("provider channel requires exact landing rehearsal before minting credentials", async () => {
  const source = await readFile(
    new URL("../.github/workflows/release-cycle-caller.yaml", import.meta.url),
    "utf8",
  );
  const caller = parseDocument(source);
  assert.ok(caller.hasIn(["on", "push", "branches"]));
  assert.equal(caller.hasIn(["on", "pull_request_target"]), false);
  assert.match(source, /LANDING: \$\{\{ github\.sha \}\}/u);
  assert.match(source, /rolling-release-compatibility\.yaml/u);
  assert.match(source, /"full:" \+ \$sha/u);
  assert.match(source, /needs\.release\.outputs\.published == 'true'/u);
  assert.ok(
    source.indexOf("Require successful full rehearsal") <
      source.indexOf("Mint the provider channel token"),
  );
  assert.match(source, /force=false/u);
});

void test("preview rehearsal cannot satisfy the full compatibility gate", async () => {
  const source = await readFile(
    new URL("../examples/rolling-release-compatibility.yaml", import.meta.url),
    "utf8",
  );
  const workflow = parseDocument(source);
  assert.deepEqual(workflow.errors, []);
  assert.equal(workflow.get("run-name"), "${{ inputs.mode }}:${{ inputs.provider-sha }}");
  assert.match(String(workflow.getIn(["jobs", "full", "if"])), /inputs\.mode == 'full'/u);
  assert.match(source, /actions\/workflows\/rolling-release\.yaml\/dispatches/u);
  assert.match(source, /\[a-f0-9\]\{40\}/u);
});

void test("brokered credential access is limited to the opted-in protected release jobs", async () => {
  const template = await readFile(
    new URL("../examples/release-cycle-oidc.yaml", import.meta.url),
    "utf8",
  );
  const caller = parseDocument(template);
  assert.deepEqual(caller.errors, []);
  assert.equal(caller.getIn(["jobs", "proposal-check", "permissions", "id-token"]), undefined);
  assert.equal(caller.getIn(["jobs", "release", "permissions", "id-token"]), "write");
  assert.doesNotMatch(template, /app-private-key|RELEASE_APP_PRIVATE_KEY/u);

  const root = new URL("../.github/workflows/", import.meta.url);
  const cycle = parseDocument(await readFile(new URL("release-cycle-oidc.yaml", root), "utf8"));
  assert.deepEqual(cycle.errors, []);
  assert.equal(
    cycle.getIn(["jobs", "preview", "uses"]),
    "./.github/workflows/release-propose.yaml",
  );
  assert.equal(cycle.getIn(["jobs", "preview", "permissions", "id-token"]), undefined);
  assert.match(String(cycle.getIn(["jobs", "preview", "if"])), /inputs\.retry-pr == ''/u);
  assert.equal(cycle.getIn(["jobs", "publish", "needs"]), "promote");
  assert.equal(cycle.getIn(["jobs", "refresh", "needs"]), "publish");
  assert.doesNotMatch(String(cycle.getIn(["jobs", "classify-push", "if"])), /pull_request/u);

  for (const [file, job] of [
    ["release-write-oidc.yaml", "write"],
    ["release-publish-oidc.yaml", "publish"],
  ]) {
    const source = await readFile(new URL(file ?? "", root), "utf8");
    const writer = parseDocument(source);
    assert.deepEqual(writer.errors, []);
    const condition = String(writer.getIn(["jobs", job ?? "", "if"]));
    assert.match(condition, /github\.ref_protected/u);
    assert.match(condition, /github\.ref == 'refs\/heads\/main'/u);
    assert.doesNotMatch(condition, /pull_request/u);
    assert.match(source, /ref: \$\{\{ job\.workflow_sha \}\}/u);
    assert.match(source, /persist-credentials: false/u);
    assert.equal(writer.getIn(["permissions", "id-token"]), "write");
    assert.equal(writer.getIn(["permissions", "contents"]), "read");
    assert.equal(
      writer.getIn(["permissions", "packages"]),
      job === "publish" ? "write" : undefined,
    );
  }
});
