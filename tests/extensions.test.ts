import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { candidate, promote, backfill, discoveryGate, receipt } from "../src/domain/extensions.ts";

const hash = (s: string) => "sha256:" + createHash("sha256").update(s).digest("hex");
const source = "1".repeat(40);
const stable = { repository: "acme/demo", version: "1.2.3", target: "2".repeat(40) };
const plan = { stable, version: "1.3.0", target: source, planId: hash("plan") };

void test("[RR-045] Given no live Azure qualification, when discovery evidence is evaluated, then never enable a writer", () => {
  const proof = {
    project: "acme/demo",
    identity: true,
    permissions: true,
    tag: true,
    release: true,
  };
  assert.equal(discoveryGate(null, proof), "PROJECT_UNAUTHORIZED");
  assert.equal(discoveryGate("acme/other", proof), "PROJECT_UNAUTHORIZED");
  for (const key of ["identity", "permissions", "tag", "release"]) {
    assert.equal(
      discoveryGate("acme/demo", { ...proof, [key]: false }),
      "UNSUPPORTED_" + key.toUpperCase(),
    );
  }
  assert.equal(discoveryGate("acme/demo", proof), "NATIVE_QUALIFICATION_REQUIRED");
});
void test("[RR-046] Given an exact reviewed historical append, when replayed, then only CHANGELOG changes or stale evidence blocks", () => {
  const base = "# Changes\r\n";
  const section = "## v1.0.0\r\n\r\n- Original text\r\n";
  const review = { source, before: hash(base), after: hash(base + section) };
  const first = backfill(source, base, section, review);
  assert.deepEqual(first, {
    path: "CHANGELOG.md",
    source,
    before: review.before,
    after: review.after,
    contents: base + section,
  });
  assert.deepEqual(backfill(source, base + section, section, review), { status: "existing" });
  for (const [head, contents, append] of [
    [stable.target, base, section],
    [source, base + "?", section],
    [source, base, ""],
    [source, base, "edited"],
    ["bad", base, section],
  ] as const)
    assert.throws(() => backfill(head, contents, append, review), /BACKFILL_CONFLICT/u);
});
void test("[RR-047] Given concurrent candidate requests, when promoting, then require exact reviewed bytes, baseline and target", async () => {
  const [a, b] = await Promise.all([
    Promise.resolve(candidate(plan, [])),
    Promise.resolve(candidate(plan, [])),
  ]);
  assert.deepEqual(a, b);
  assert.equal(a.ref, "refs/tags/v1.3.0-rc.1");
  assert.equal(a.stableAlias, false);
  const next = candidate({ ...plan, target: "3".repeat(40), planId: hash("next") }, [a]);
  assert.equal(next.ref, "refs/tags/v1.3.0-rc.2");
  assert.deepEqual(candidate(plan, [a]), a);
  assert.deepEqual(promote(a, a.id, plan), {
    version: plan.version,
    target: source,
    candidateId: a.id,
    stableAlias: false,
  });
  for (const change of [
    { version: "1.4.0" },
    { target: stable.target },
    { stable: { ...stable, version: "1.2.4" } },
    { planId: hash("other") },
  ]) {
    assert.throws(() => promote(a, a.id, { ...plan, ...change }), /CANDIDATE_CONFLICT/u);
  }
  assert.throws(() => promote(a, b.id + "x", plan));
  assert.throws(() => promote({ ...a, ref: "refs/tags/v1.3.0" }, a.id, plan));
  for (const bad of [
    { ...plan, version: "1.2.0" },
    { ...plan, version: "x" },
    { ...plan, target: "1".repeat(64) },
    { ...plan, planId: "bad" },
    { ...plan, stable: { ...stable, target: "bad" } },
  ])
    assert.throws(() => candidate(bad, []));
  for (const prior of [[a, a], [next], [{ ...a, id: "bad" }], [{ ...a, version: "2.0.0" }]])
    assert.throws(() => candidate(plan, prior));
});
void test("[RR-048] Given a release, when exporting by audience, then output is canonical, repeatable and private details never leak", () => {
  const tag = {
    repository: stable.repository,
    tag: "v1.3.0",
    objectSha: source,
    commitSha: source,
    peeled: true,
  };
  const release = {
    id: "secret",
    repository: stable.repository,
    name: "private",
    body: "<script>",
    tag: tag.tag,
    targetOid: source,
    draft: false,
    prerelease: false,
    latest: true,
  };
  const result = { status: "published", action: "created", release, tag } as const;
  const pub = receipt(result, "public");
  assert.equal(pub, receipt({ ...result, action: "existing" }, "public"));
  assert.doesNotMatch(pub, /acme|secret|private|script/u);
  assert.match(receipt(result, "operator"), /acme/u);
  assert.match(JSON.parse(pub).id, /^sha256:[a-f0-9]{64}$/u);
  for (const bad of [
    { ...release, draft: true },
    { ...release, prerelease: true },
    { ...release, repository: "other" },
    { ...release, targetOid: stable.target },
    { ...release, tag: "v1.2.3" },
  ])
    assert.throws(() => receipt({ ...result, release: bad }, "public"));
});
