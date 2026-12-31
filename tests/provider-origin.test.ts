import assert from "node:assert/strict";
import test from "node:test";
import { repositoryFromRemote } from "../src/adapters/release-git-records.ts";
void test("Git origins bind canonical paths to their own forge", () => {
  for (const remote of [
    "https://github.com/acme/widget.git",
    "git@github.com:acme/widget",
    "ssh://git@github.com/acme/widget.git",
  ]) {
    assert.equal(repositoryFromRemote(remote, "github"), "acme/widget");
    assert.equal(repositoryFromRemote(remote, "source"), null);
  }
  for (const remote of [
    "https://org@dev.azure.com/org/project/_git/repo",
    "git@ssh.dev.azure.com:v3/org/project/repo",
  ]) {
    assert.equal(repositoryFromRemote(remote, "ado"), "org/project/repo");
  }
  for (const remote of [
    "https://github.com.evil/acme/widget",
    "https://github.com/acme/../widget",
    "https://github.com/a/b?ref=x",
    "https://github.com/a/%2fb",
    "https://github.com/a/b\nextra",
    "https://source.tanstack.com/@acme/widget",
  ])
    assert.equal(repositoryFromRemote(remote, "github"), null);
});

import { repositoryIdentity, branchIdentity } from "../src/domain/release-plan/identity.ts";
void test("Branch and repository identity reject ambiguous Git paths and cross-provider namespaces", () => {
  for (const ref of [
    "",
    ".hidden",
    "HEAD..main",
    "x.lock",
    "a/",
    "feature/@{2}",
    "refs//b",
    "..",
    "@",
    "-option",
    "foo.",
    "feature/[a",
    "feature\\b",
    "a:b",
    "x y",
    "f\nb",
    "a/.b",
    "x?",
    "^",
    "a~b",
  ])
    assert.equal(branchIdentity(ref), false, ref);
  assert.equal(branchIdentity("feature/abc-d.2"), true);
  assert.equal(repositoryIdentity(0, "ado"), false);
  assert.equal(repositoryIdentity("acme/widget", "ado"), false);
  assert.equal(repositoryIdentity("acme/project/widget", "github"), false);
  assert.equal(repositoryIdentity("acme/project/widget", "ado"), true);
  assert.equal(repositoryIdentity("acme/..", "source"), false);
  assert.equal(repositoryIdentity("acme/p..q", "source"), false);
  assert.equal(repositoryIdentity("acme/p.", "github"), false);
});
