import assert from "node:assert/strict";
import test from "node:test";

import { parseReleasePublicationInput } from "../src/domain/release/publication-parser.ts";
import { publicationInput } from "./helpers/publication-fixture.ts";

function withLanding(overrides: Record<string, unknown>): unknown {
  const input = publicationInput();
  return { ...input, landing: { ...input.landing, ...overrides } };
}

function withProposal(overrides: Record<string, unknown>): unknown {
  const input = publicationInput();
  return { ...input, proposal: { ...input.proposal, ...overrides } };
}

void test("M5 publication input parser rejects malformed external evidence", () => {
  const cases: readonly unknown[] = [
    null,
    {},
    withProposal({ head: "abbreviated" }),
    withProposal({ objectFormat: "sha256" }),
    withProposal({ title: "chore: wrong" }),
    withLanding({ repository: "other/widget" }),
    withLanding({ base: "topic" }),
    withLanding({ head: "abbreviated" }),
    withLanding({ sha: "abbreviated" }),
    withLanding({ tree: "abbreviated" }),
    withLanding({ previousMain: "abbreviated" }),
    withLanding({ parents: ["abbreviated"] }),
    withLanding({ parents: "not-an-array" }),
    withLanding({ mergeMethod: "invalid" }),
    withLanding({ humanMerge: "yes" }),
    withLanding({ dismissedApprovals: "no" }),
    withLanding({ requiredApprovals: -1 }),
    withLanding({ requiredApprovals: 1.5 }),
    withLanding({ requiredApprovals: "1" }),
    withLanding({ approvals: "not-an-array" }),
    withLanding({ approvals: [{ sha: "abbreviated", actor: "reviewer" }] }),
    withLanding({ approvals: [{ sha: "c".repeat(40), actor: "bad\nactor" }] }),
    withLanding({ subject: "bad\nsubject" }),
    withLanding({ body: "not-null" }),
    withLanding({ merger: " " }),
    withLanding({ author: "not valid!" }),
    withLanding({ gitAuthor: null }),
    withLanding({ gitAuthor: { name: "", email: "alice@example.invalid" } }),
    withLanding({ requiredChecks: "lint" }),
    withLanding({ checks: [42] }),
    { ...publicationInput(), expectedReleaseId: " " },
    { ...publicationInput(), expectedReleaseId: "" },
  ];

  for (const input of cases) assert.equal(parseReleasePublicationInput(input), null);
});

void test("M5 publication input parser accepts ID variants and rejects cross-field mismatches", () => {
  const withId = parseReleasePublicationInput(publicationInput());
  assert.notEqual(withId, null);
  if (withId !== null) assert.equal(withId.expectedReleaseId, "release-1");

  const withoutId = parseReleasePublicationInput({
    ...publicationInput(),
    expectedReleaseId: undefined,
  });
  assert.notEqual(withoutId, null);
  if (withoutId !== null) assert.equal(withoutId.expectedReleaseId, undefined);

  const mismatches: readonly unknown[] = [
    withLanding({ head: "b".repeat(40) }),
    withLanding({ tree: "a".repeat(40) }),
    withLanding({ subject: "chore: wrong" }),
    withLanding({ body: "not-null" }),
  ];
  for (const input of mismatches) assert.equal(parseReleasePublicationInput(input), null);
});

void test("M5 rejects malformed reviewer identities before interpreting approvals", () => {
  const sha = publicationInput().proposal.head;
  for (const actor of [" ", "reviewer ", " reviewer"]) {
    assert.equal(
      parseReleasePublicationInput(withLanding({ approvals: [{ sha, actor }] })) === null,
      true,
    );
  }
});

const appLogin = "rolling-release-log[bot]";
const appEmail = "356902848+rolling-release-log[bot]@users.noreply.github.com";

interface GithubFixture {
  readonly proposal: { readonly title: string };
  readonly landing: Record<string, unknown> & {
    readonly github: Record<string, unknown> & { readonly commitAuthor: Record<string, unknown> };
  };
}

function githubLanding(overrides: Record<string, unknown> = {}): GithubFixture {
  const base = publicationInput();
  const title = base.proposal.title;
  const pullRequestNumber = 9;
  return {
    ...base,
    landing: {
      ...base.landing,
      provider: "github",
      mergeMethod: "squash",
      subject: title,
      parents: [base.landing.previousMain],
      author: appLogin,
      gitAuthor: { name: appLogin, email: appEmail },
      github: {
        pullRequestNumber,
        squashMessage:
          title +
          " (#" +
          pullRequestNumber +
          ")\n\nCo-authored-by: " +
          appLogin +
          " <" +
          appEmail +
          ">",
        pullRequestAuthor: { id: 356902848, login: appLogin, type: "Bot" },
        commitAuthor: {
          id: 356902848,
          login: appLogin,
          type: "Bot",
          name: appLogin,
          email: appEmail,
        },
        hasCurrentHeadChangesRequested: false,
      },
      ...overrides,
    },
  };
}

void test("M5 GitHub squash input requires exact native suffix, App trailer, and App API identities", () => {
  const valid = parseReleasePublicationInput(githubLanding());
  assert.notEqual(valid, null);
  if (valid) {
    assert.equal(valid.landing.provider, "github");
    if (valid.landing.provider === "github")
      assert.equal(valid.landing.github.pullRequestNumber, 9);
  }

  const base = githubLanding();
  const github = base.landing.github;
  const message = String(github.squashMessage);
  const cases: unknown[] = [
    { ...base, landing: { ...base.landing, provider: null } },
    { ...base, landing: { ...base.landing, github: undefined } },
    { ...base, landing: { ...base.landing, github: { ...github, pullRequestNumber: 8 } } },
    {
      ...base,
      landing: {
        ...base.landing,
        github: { ...github, squashMessage: message.replace("(#9)", "(#8)") },
      },
    },
    {
      ...base,
      landing: { ...base.landing, github: { ...github, squashMessage: base.proposal.title } },
    },
    {
      ...base,
      landing: {
        ...base.landing,
        github: {
          ...github,
          squashMessage: message.replace(
            appLogin + " <" + appEmail + ">",
            "Rolling Release <rolling-release@example.invalid>",
          ),
        },
      },
    },
    {
      ...base,
      landing: {
        ...base.landing,
        github: { ...github, squashMessage: message + "\n\nUnexpected body" },
      },
    },
    {
      ...base,
      landing: {
        ...base.landing,
        github: {
          ...github,
          squashMessage: message + "\nCo-authored-by: " + appLogin + " <" + appEmail + ">",
        },
      },
    },
    {
      ...base,
      landing: {
        ...base.landing,
        github: {
          ...github,
          pullRequestAuthor: { id: 7, login: appLogin, type: "Bot" },
        },
      },
    },
    {
      ...base,
      landing: {
        ...base.landing,
        github: {
          ...github,
          commitAuthor: { ...github.commitAuthor, type: "User" },
        },
      },
    },
    {
      ...base,
      landing: {
        ...base.landing,
        github: { ...github, hasCurrentHeadChangesRequested: undefined },
      },
    },
  ];
  for (const input of cases) assert.equal(parseReleasePublicationInput(input), null);
});

void test("M5 GitHub accepts provider CRLF and one terminal newline only", () => {
  const input = githubLanding();
  const message = String(input.landing.github.squashMessage);
  for (const suffix of ["\n", "\r\n"]) {
    const parsed = parseReleasePublicationInput({
      ...input,
      landing: {
        ...input.landing,
        github: {
          ...input.landing.github,
          squashMessage: message.replaceAll("\n", "\r\n") + suffix,
        },
      },
    });
    assert.notEqual(parsed, null);
  }
});
