# M4 immutable proposal lifecycle

M4 adds a hosted-proposal reconciliation use case on top of the existing deterministic planner and transactional tree generator. Local `propose` behavior is unchanged: it writes only a new output directory and never mutates Git refs, Source, tags, releases, or registries.

## Commands

```sh
# Read-only local artifact generation (the default)
node src/cli.ts propose --repository <owner/name> --root <checkout> \
  --evidence <captured-evidence.json> --output <new-output-directory> --json

# Hosted reconciliation; no local output directory is published
node src/cli.ts propose --repository <owner/name> --root <checkout> \
  --evidence <captured-evidence.json> --write --enable-writes --json
```

`--write` without `--enable-writes` returns `WRITES_DISABLED`. `--enable-writes` without `--write`, and `--output` together with `--write`, are invalid argument combinations. Hosted mode generates and verifies the complete tree in memory, including a deterministic commit whose parent is the reviewed source and whose subject is exactly `chore(release): vX.Y.Z`.

## Immutable identity and reconciliation

The proposal record binds repository, `release/next` stream, baseline, source, producer, configuration digest, plan digest/version, deterministic head and tree OIDs, object format, title, full rendered notes, generated file/input hashes, tree entries, and manifest digest. The proposal ID is deterministic; the idempotency key is derived from repository + stream + baseline + source + plan digest. A changed head or tree changes the record ID but does not silently authorize a different write.

Every hosted invocation follows the same read-decide-apply-verify path:

1. Observe the authoritative stream and re-read the release branch/HEAD.
2. Return an existing byte-identical open/ready record as a no-op. Edited, foreign, merged, closed, stale, or unknown observations block without mutation.
3. Create only when absence is consistent, the source is still current immediately before the write, and the adapter proves atomic creation, immutable refs, draft creation, and consistent reads.
4. Read back after every create attempt. A lost response is reconciled by observation, never by a blind second create. An unresolved lost response returns retryable `PROPOSAL_WRITE_UNVERIFIED`.
5. Closed proposals require explicit owner retirement/replan; this milestone does not fake closure or force-update `release/next`.

The production Source adapter currently reports `PROPOSAL_WRITE_UNSUPPORTED`: atomic ownership, immutable hosted refs, and consistent write read-back have not been qualified. No writer token or network request is needed for that blocker. Controlled `ProposalLifecyclePort` fixtures exercise positive, conflict, concurrency, lost-response, and retry behavior without claiming hosted qualification.

## Acceptance traceability

| M4 scenario                                 | Executable coverage                                                                                                                      |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| M4-01 writes disabled/read-only diagnostics | `tests/proposal-lifecycle-cli.test.ts`, `tests/integration/proposal-lifecycle.integration.test.ts`                                       |
| M4-02 immutable identity and replay         | `tests/proposal-lifecycle.test.ts`, `tests/proposal-lifecycle-cli.test.ts`                                                               |
| M4-03 concurrent owners                     | `tests/proposal-lifecycle.test.ts` (controlled CAS outcomes; 101-landing planner regression remains in `tests/release-plan-cli.test.ts`) |
| M4-04 stale HEAD at each boundary           | `tests/proposal-lifecycle.test.ts`, existing `tests/integration/proposal.integration.test.ts`                                            |
| M4-05 lost response and foreign ref         | `tests/proposal-lifecycle.test.ts`                                                                                                       |
| M4-06 no rewrite/retirement                 | `tests/proposal-lifecycle.test.ts`                                                                                                       |
| M4-07 atomic tree/output publication        | `tests/proposal-transaction.test.ts`, `tests/integration/proposal.integration.test.ts`                                                   |
| M4-08 effective policy/human merge boundary | Existing doctor/write-policy suites; hosted merge authorization remains M5                                                               |

Shared #290 regressions A01–A09 and B01–B07 remain in the M1/M3 suites. C01–C09 mutation reconciliation is exercised at the controlled lifecycle port boundary; no live hosted write is performed.

## Verification and limits

Run `pnpm verify`, `pnpm check:commit-range`, and `pnpm test:integration`. The packaged CLI integration covers disabled and unqualified Source write paths. Hosted SHA-256, atomic Source draft/ref creation, effective branch-rule enforcement, and real human merge authorization are not claimed as live-qualified by these fixtures.
