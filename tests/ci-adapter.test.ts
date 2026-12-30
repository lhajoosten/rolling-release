import assert from "node:assert/strict";
import test from "node:test";
import { readCiIdentity } from "../src/adapters/ci.ts";

const fullEnvironment: NodeJS.ProcessEnv = {
  TSS_REPO: "acme/widget",
  TANSTACK_SOURCE_REPOSITORY: "acme/widget",
  TANSTACK_SOURCE_JOB_ID: "job",
  TANSTACK_SOURCE_SHA: "a".repeat(40),
  TANSTACK_SOURCE_REF: "refs/heads/main",
  TANSTACK_SOURCE_EVENT: "push",
  TSS_ACTOR: "lhajoosten",
  ROLLING_RELEASE_SOURCE_CONTEXT_REF: "refs/heads/main",
  ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "protected",
  ROLLING_RELEASE_SOURCE_CONTEXT_PROTECTED_INVOCATION: "true",
  TSS_TOKEN: "fixture-token",
};

void test("Given a complete Source CI environment, When identity is read, Then every field is observed", () => {
  const identity = readCiIdentity(fullEnvironment);

  assert.equal(identity.kind, "source");
  assert.equal(identity.detected, true);
  assert.equal(identity.actor, "lhajoosten");
  assert.equal(identity.repository, "acme/widget");
  assert.equal(identity.sourceRepository, "acme/widget");
  assert.equal(identity.jobId, "job");
  assert.equal(identity.ref, "refs/heads/main");
  assert.equal(identity.sourceRef, "refs/heads/main");
  assert.equal(identity.event, "push");
  assert.equal(identity.sourceRevision, "a".repeat(40));
  assert.equal(identity.contextRevision, "a".repeat(40));
  assert.equal(identity.trust, "protected");
  assert.equal(identity.protectedInvocation, true);
  assert.equal(identity.credentialPresent, true);
});

void test("Given any missing required CI variable, When identity is read, Then it falls back to the local observation", () => {
  for (const key of [
    "TSS_REPO",
    "TANSTACK_SOURCE_REPOSITORY",
    "TANSTACK_SOURCE_JOB_ID",
    "TANSTACK_SOURCE_SHA",
    "TANSTACK_SOURCE_REF",
  ] satisfies (keyof NodeJS.ProcessEnv)[]) {
    const environment = { ...fullEnvironment };
    delete environment[key];
    const identity = readCiIdentity(environment);
    assert.equal(identity.kind, "local", key);
    assert.equal(identity.detected, false, key);
    assert.equal(identity.actor, null, key);
    assert.equal(identity.credentialPresent, false, key);
  }
});

void test("Given each actor environment source, When identity is read, Then the actor resolves by precedence", () => {
  const withoutPrimary = { ...fullEnvironment };
  delete withoutPrimary.TSS_ACTOR;

  assert.equal(readCiIdentity(fullEnvironment).actor, "lhajoosten");
  assert.equal(
    readCiIdentity({ ...withoutPrimary, TANSTACK_SOURCE_ACTOR: "secondary" }).actor,
    "secondary",
  );
  assert.equal(
    readCiIdentity({
      ...withoutPrimary,
      TANSTACK_SOURCE_ACTOR: "secondary",
      ROLLING_RELEASE_SOURCE_CONTEXT_ACTOR: "tertiary",
    }).actor,
    "secondary",
  );

  const onlyContextActor = { ...withoutPrimary };
  delete onlyContextActor.TANSTACK_SOURCE_ACTOR;
  assert.equal(
    readCiIdentity({
      ...onlyContextActor,
      ROLLING_RELEASE_SOURCE_CONTEXT_ACTOR: "tertiary",
    }).actor,
    "tertiary",
  );
  assert.equal(readCiIdentity(withoutPrimary).actor, null);
});

void test("Given trust, invocation and token variations, When identity is read, Then they are parsed without exposing the token", () => {
  assert.equal(
    readCiIdentity({ ...fullEnvironment, ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "trusted" }).trust,
    "trusted",
  );
  assert.equal(
    readCiIdentity({ ...fullEnvironment, ROLLING_RELEASE_SOURCE_CONTEXT_TRUST: "other" }).trust,
    "unknown",
  );
  const noTrust = { ...fullEnvironment };
  delete noTrust.ROLLING_RELEASE_SOURCE_CONTEXT_TRUST;
  assert.equal(readCiIdentity(noTrust).trust, "unknown");

  assert.equal(
    readCiIdentity({
      ...fullEnvironment,
      ROLLING_RELEASE_SOURCE_CONTEXT_PROTECTED_INVOCATION: "false",
    }).protectedInvocation,
    false,
  );

  const noToken = { ...fullEnvironment };
  delete noToken.TSS_TOKEN;
  assert.equal(readCiIdentity(noToken).credentialPresent, false);
  assert.equal(readCiIdentity({ ...fullEnvironment, TSS_TOKEN: "" }).credentialPresent, false);
});
