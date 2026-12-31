import assert from "node:assert/strict";
import test from "node:test";

import { runCli } from "../src/cli/run.ts";
import type {
  ImmutableProposalRecord,
  ProposalLifecycleCapabilities,
  ProposalObservation,
} from "../src/domain/proposal/lifecycle.ts";
import type {
  ProposalCreateRequest,
  ProposalCreateResult,
  ProposalLifecyclePort,
} from "../src/ports/lifecycle.ts";
import { proposalFixture, repository } from "./helpers/proposal-fixture.ts";

const qualified: ProposalLifecycleCapabilities = {
  createDraft: true,
  atomicCreate: true,
  immutableRefs: true,
  consistentReads: true,
  closePullRequest: false,
};

function controlledPort(): {
  readonly port: ProposalLifecyclePort;
  readonly creates: readonly ProposalCreateRequest[];
  readonly current: () => ImmutableProposalRecord | null;
} {
  let current: ImmutableProposalRecord | null = null;
  const creates: ProposalCreateRequest[] = [];
  return {
    creates,
    current: () => current,
    port: {
      capabilities: qualified,
      observePublication: async () => ({ pending: false }),
      observe: async (): Promise<ProposalObservation> =>
        current === null ? { state: "absent" } : { state: "present", proposal: current },
      create: async (request): Promise<ProposalCreateResult> => {
        creates.push(request);
        current = request.record;
        return { status: "created", proposal: request.record };
      },
    },
  };
}

async function invoke(
  root: string,
  evidencePath: string,
  lifecycle?: ProposalLifecyclePort,
): Promise<{ readonly code: number; readonly output: string; readonly errors: string }> {
  let output = "";
  let errors = "";
  const code = await runCli(
    [
      "propose",
      "--write",
      "--enable-writes",
      "--json",
      "--repository",
      repository,
      "--evidence",
      evidencePath,
    ],
    {
      cwd: root,
      env: { TSS_TOKEN: "fixture-token" },
      ...(lifecycle === undefined ? {} : { lifecycle }),
      stdout: (text) => {
        output += text;
      },
      stderr: (text) => {
        errors += text;
      },
    },
  );
  return { code, output, errors };
}

void test("M4 CLI write mode is disabled without explicit protected enablement", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    let output = "";
    const code = await runCli(
      [
        "propose",
        "--write",
        "--json",
        "--repository",
        repository,
        "--evidence",
        fixture.evidencePath,
      ],
      {
        cwd: fixture.root,
        env: { TSS_TOKEN: "fixture-token" },
        stdout: (text) => {
          output += text;
        },
        stderr: () => undefined,
      },
    );

    assert.equal(code, 1);
    assert.equal(JSON.parse(output).blockers[0].code, "WRITES_DISABLED");
  } finally {
    await fixture.cleanup();
  }
});

void test("M4 CLI fails closed when Source write guarantees are unqualified", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    const result = await invoke(fixture.root, fixture.evidencePath);

    assert.equal(result.code, 1);
    assert.equal(result.errors, "");
    assert.equal(JSON.parse(result.output).blockers[0].code, "PROPOSAL_WRITE_UNSUPPORTED");
  } finally {
    await fixture.cleanup();
  }
});

void test("M4 public CLI replay creates one controlled draft and reuses the identical record", async () => {
  const fixture = await proposalFixture({ versions: false });
  const controlled = controlledPort();
  try {
    const first = await invoke(fixture.root, fixture.evidencePath, controlled.port);
    const second = await invoke(fixture.root, fixture.evidencePath, controlled.port);

    assert.equal(first.code, 0, first.errors);
    assert.equal(second.code, 0, second.errors);
    const firstProposal = JSON.parse(first.output).proposal;
    const secondProposal = JSON.parse(second.output).proposal;
    assert.deepEqual(secondProposal, firstProposal);
    assert.equal(controlled.creates.length, 1);
    assert.equal(controlled.current()?.head, firstProposal.head);
  } finally {
    await fixture.cleanup();
  }
});

void test("M4 CLI rejects ambiguous write and output options", async () => {
  const fixture = await proposalFixture({ versions: false });
  try {
    let errors = "";
    const code = await runCli(
      [
        "propose",
        "--enable-writes",
        "--repository",
        repository,
        "--evidence",
        fixture.evidencePath,
        "--output",
        fixture.outputParent + "/out",
      ],
      {
        cwd: fixture.root,
        env: {},
        stdout: () => undefined,
        stderr: (text) => {
          errors += text;
        },
      },
    );

    assert.equal(code, 1);
    assert.match(errors, /--enable-writes requires --write/u);
  } finally {
    await fixture.cleanup();
  }
});
