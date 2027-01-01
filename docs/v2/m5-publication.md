# M5 verified merge-to-tag and release publication

M5 publishes only an exact, human-merged release landing. It reconstructs the M4 immutable proposal from the captured plan, validates the supplied proposal and native landing evidence, corroborates the landing with local Git, and reconciles tag and vendor-release stages independently.

## Command

```sh
node src/cli.ts publish \
  --repository <owner/name> \
  --root <checkout> \
  --evidence <captured-evidence.json> \
  --input <proposal-and-landing.json> \
  --enable-writes \
  --json
```

`--input` is a schema-1 JSON object containing:

- `proposal`: the complete immutable record returned by M4, including its deterministic ID, head, tree, configuration/plan digests, files, inputs, and tree entries.
- `landing`: native merged-PR evidence with repository, `main` base, proposal head, landing SHA/tree, ordered parents, exact one-line release subject, `body: null`, merge method, previous main SHA, human merger, provider author, Git author, required checks, current-head approvals, and dismissal state.
- `expectedReleaseId`: optional provider release ID to bind a retry. A missing ID is allocated only by a qualified publisher; an existing ID must match when supplied.

Without `--enable-writes`, the command returns `PUBLICATION_WRITES_DISABLED`. Malformed input returns `LANDING_INVALID`; a proposal that differs from the reconstructed plan returns `LANDING_CONFLICT`.

## Authorization

Before any artifact write, M5 requires:

- the supplied proposal to equal the reconstructed immutable proposal, except for an allowed open/ready state transition;
- native merged status, exact repository/base/head/tree, and the release title `chore(release): vX.Y.Z` with no commit body;
- merge parents exactly `[previousMain, proposalHead]` for a merge or `[previousMain]` for a squash;
- the actual Git commit to have the same SHA, tree, ordered parents, subject, provider author, and Git author;
- the exact reviewed source as previousMain, with the landing first on the protected first-parent path and proposalHead ancestry for a merge;
- every required check, a deliberate human merge, and, in team mode, the configured number of distinct current-head approvals with no stale/dismissed approval.

Later ordinary commits on `main` do not move the target: the original landing must remain an ancestor of the current head. A later release or ordinary merge is left for the next cycle.

## Release downloads and evidence

Only files explicitly selected for distribution, such as a packaged CLI binary, belong in release downloads. A release without distribution files has no uploaded assets. Keep the changelog in Git and render the release notes in the release body. Keep `review.json` and `release-receipt.json` in CI or provider evidence storage. A replay verifies the same tag, release and evidence without replacing historical files.

## Reconciliation

The tag stage observes first and creates only on proven absence. An existing tag must peel to the exact landing SHA; moved, conflicting, malformed, or unverifiable tags block without mutation. Tag creation is followed by authoritative read-back.

Only after tag verification does the release stage observe and, if absent and permitted, create a non-draft, non-prerelease, non-latest vendor release with the frozen notes, name, repository, tag, and target. Existing releases must match every field and any expected release ID. Lost responses are read back rather than blindly retried; unresolved responses return retryable `PUBLICATION_WRITE_UNVERIFIED`.

The production Source adapter currently returns `PUBLICATION_UNSUPPORTED`: hosted atomic tag immutability, release visibility, effective-rule evaluation, and consistent read-back have not been qualified. No live tag, release, image, credential change, or deployment is performed by the tests.

## Acceptance traceability

| M5 scenario                                                         | Executable coverage                                                                                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| M5-01 wrong identity/author/base/head/parent/tree/producer          | `tests/release-publication.test.ts`, `tests/release-publication-cli.test.ts`                                                    |
| M5-02 exact human merge, checks, ordered parents, Git corroboration | `tests/release-publication.test.ts`                                                                                             |
| M5-03 stale approval/current-head policy                            | `tests/release-publication.test.ts`                                                                                             |
| M5-04 original landing with later main commits                      | authority callback and Git ancestry checks in `src/application/publish-release.ts`                                              |
| M5-05/06 lost tag/release responses and existing artifacts          | `tests/release-publication.test.ts`                                                                                             |
| M5-07 conflicting existing release fields                           | `tests/release-publication.test.ts`                                                                                             |
| M5-08 incomplete release blocks a competing proposal                | `tests/proposal-lifecycle.test.ts` (`PUBLICATION_PENDING`, zero creates)                                                        |
| M5-09 recursive release events                                      | Separate `publish` and `propose` entrypoints; release-wrapper planner regressions remain in `tests/release-plan-review.test.ts` |

Shared #290 A04–A09 and C01–C09 are covered at the controlled Git/publication port boundary. Hosted write qualification remains explicitly unproven.

## Verification

Run `pnpm verify`, `pnpm check:commit-range`, and `pnpm test:integration`. The integration suite executes the built CLI for disabled and unsupported publication paths; positive tag/release journeys use controlled typed ports and are not represented as live hosted evidence.
