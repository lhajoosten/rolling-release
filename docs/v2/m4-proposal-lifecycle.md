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

1. Observe the authoritative stream. Compare local HEAD and the independently observed protected main head with the frozen source. Check pending publication and native authority on observation, immediately before creation and on readback. If the forge cannot prove the current repository, effective protection and writer authority, return an unknown observation. An adapter must enforce source and exclusive stream ownership at the mutation itself. A read followed by an unconditional push has a race.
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

## Native writer qualification

The protected head is a new required observation for any injected lifecycle port. An adapter must read it independently of the checkout. Losing protection blocks even an existing draft replay. An observed proposal can be returned as evidence of a race without reporting successful publication.

The protected writer must bind the authenticated repository, actor and immutable proposal to the expected main revision **at creation**. Checking main before and after a request detects a race, but cannot prevent a stale draft from being created. A lost response is reconciled by reading the same identity. A positive receipt that contradicts the requested or observed object is a conflict. A changed source requires explicit retirement and replanning. Never refresh a ready proposal in place.

### Native canary results

All three synthetic repositories reproduced the same per-repository proposal tree on two local runs of RC2. Native policy probes used isolated scratch refs. No release draft was merged or published during these tests.

| Provider    | Verified boundary                                                                                                                                                                                                                                                                                                                    | Why the hosted operation remains blocked                                                                                                                                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source      | A branch rule rejected a direct fast-forward.                                                                                                                                                                                                                                                                                        | A [protected tag](https://source.tanstack.com/docs/ci/branch-rules) still permits privileged jobs and admins to move or delete it. There is no qualified create-only writer.                                                                                                                                                                                                      |
| GitHub      | A read-only job proved its installation scope was one repository. Separate rules denied update and deletion for both a branch and a tag. Immutable releases are enabled for future publications.                                                                                                                                     | [Create a pull request](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) accepts branch names. Neither the REST request nor GraphQL CreatePullRequestInput binds creation to an expected base OID. A [create-only ref](https://docs.github.com/en/rest/git/refs#create-a-reference) does not establish exclusive writer identity or that main stayed unchanged. |
| Azure Repos | A policy rejected a fast-forward. A second [ref claim](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/refs/update-refs?view=azure-devops-rest-7.1) with an all-zero oldObjectId failed. The project build identity has read and tag creation rights with explicit denials for force-push, management and policy bypass. | The service has no branch or PR creation grant. [Create a pull request](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/create?view=azure-devops-rest-7.1) does not offer the ref API's expected-old-object guard. A tag and a completed pipeline do not constitute a vendor release.                                                                   |

### Qualification before enablement

Use an isolated repository and the actual short-lived writer identity. Prove that only the designated identity can reserve the proposal stream and that its own permissions cannot change or delete reviewed objects. Test simultaneous claims, a lost response, a closed or reviewed proposal and a main advance during the operation. Require a native conditional operation or a trusted transaction that enforces this boundary across **all** competing writers. Workflow concurrency by itself cannot serialize human merges.

Verify the human merge independently against native identities, current-head approvals, required checks, exact Git parents and tree. Verify the landing again before each mutation and on replay. Only create a new tag when a qualified release publisher is also available. Keep image publication separate and require the exact vendor release and an immutable registry.

Use `propose --output` for local generation. With matching explicit GitHub or Azure evidence, `--json` on unsupported hosted stages returns a nonzero exit with a typed blocker and provider-specific detail. Runtime credentials cannot opt into missing guarantees. Offline planning still accepts provider selection from captured evidence. Hosted operations pin the selected provider for the entire use case.
