# M8 historical adoption and migration

M8 adds a read-only `migrate --dry-run` entry point for upgrading from V1 and explicitly adopting imported or untagged history. It verifies legacy review evidence, proposal state, exact Git/native landing mappings, the release baseline, and historical changelog identities. It does not apply a proposal, mutate refs, tags, releases, or historical evidence, or perform a consumer rollout.

## Commands

```sh
node src/cli.ts migrate --dry-run \
  --repository <owner/name> \
  --mapping <legacy-mappings.json> \
  --observation <legacy-observation.json> \
  --json
```

For history without a stable tag, supply a reviewed exclusive boundary either through `--start-sha <full-commit-oid>` or one mapping with `baseline: true`:

```sh
node src/cli.ts migrate --dry-run \
  --repository <owner/name> \
  --start-sha <full-commit-oid> \
  --json
```

Captured consumer qualification is a separate mode:

```sh
node src/cli.ts migrate --dry-run \
  --repository <owner/name> \
  --consumers <consumer-pins.json> \
  --json
```

`--dry-run` is mandatory; omitting it exits `1`. Provider and repository selection follow the existing V2 environment rules. `--proposal <number>` can read a native legacy PR to establish its current state. Provider operations used by migration are reads only.

## Legacy evidence and proposal states

The migration reads `.rolling-release/review.json` only as historical verification input. The schema-1 review must have a consistent provider, repository, `main` branch, full Git object IDs, stable versions, unique PR numbers, safe file paths, and SHA-256 file digests. Malformed or contradictory evidence fails closed.

`--observation` supplies a captured legacy proposal state with optional `head`, `landing`, and `published` identities. The states remain distinct:

- `open`, `ready`, and `approved` return `pending`; the legacy proposal must finish or be safely retired through its reviewed provider flow.
- `closed` returns `retired` and leaves the proposal retired.
- `stale` returns `blocked` with `LEGACY_PROPOSAL_STALE`.
- `merged` requires a matching peeled tag and a non-draft stable provider release at the exact landing. The captured `published` flag alone cannot authorize adoption. The landing must have the reviewed source as its first parent and contain the exact historical review. V1 file checksums are verified at that landing. Raw V1 hexadecimal digests and prefixed SHA-256 digests are both accepted. The adopted version becomes the exclusive baseline for subsequent mappings.

A normal migration report exits `0` only for `ready` or `retired`. `pending` and `blocked` reports exit `1`. Consumer qualification exits `0` only when every consumer is `green`.

## Historical landing mappings

Each schema-1 mapping binds the repository, PR number, target (`main` or an exact `vX.Y.Z` tag), baseline flag, and the base, head, landing, and original commits. Every commit mapping records its full OID, tree, ordered parents, subject, and Git author. Migration corroborates these values against both native PR evidence and local Git, requires complete coverage of the selected first-parent range, and rejects conflicting, duplicate, overlapping, mixed-format, or ambiguous associations.

An untagged checkout needs exactly one reviewed reachable baseline. Missing, abbreviated, ambiguous, unrelated, or changed boundaries block adoption; M8 never infers a bootstrap or retags history.

The historical `CHANGELOG.md` is read at the reviewed source revision. A ready report includes its SHA-256 digest and byte length, and any files listed by the legacy review must match their recorded digests. The command never rewrites those bytes.

## Captured consumer qualification

The consumer input is schema `1` and contains one unique entry per repository with the checkout head, stable tags and expected latest tag, configuration, legacy-review presence, Source lock and workflow text, manifest files, and optional pin-reachability evidence.

Qualification checks the legacy review, configuration, baseline, exactly one immutable provider pin, runtime/pin agreement, lockfile consistency, and reachability evidence. Every result has `live: "not-performed"`. The captured Rolling Release, Lint Gate, Upkeep, Product Tree, and Observabot fixture remains blocked; a synthetic controlled fixture can demonstrate a green report without representing a live consumer migration.

## Operational limits

This milestone does not qualify live consumers, hosted migration writes, inaccessible registry/original evidence, a partially upgraded caller, an authorized canary, or rollback rehearsal. Product Tree #497 and an untagged consumer without a reviewed baseline remain blocked pending approved evidence. No real release, deployment, credential change, or website publication is performed.

## Acceptance traceability

| Scenario                                               | Executable coverage or remaining gap                               |
| ------------------------------------------------------ | ------------------------------------------------------------------ |
| M8-01 legacy proposal states                           | `tests/migration.test.ts`, `tests/migration-cli.test.ts`           |
| M8-02 stable tag and historical changelog preservation | `tests/migration.test.ts`, `tests/migration-cli.test.ts`           |
| M8-03 exact reviewed landing mappings                  | `tests/migration-validation.test.ts`, `tests/migration.test.ts`    |
| M8-04 explicit untagged adoption boundary              | `tests/migration.test.ts`, `tests/migration-cli.test.ts`           |
| M8-05 consumer pin, lock, runtime and baseline checks  | `tests/migration-consumers.test.ts`, `tests/migration-cli.test.ts` |
| M8-06 live consumer and partial-upgrade qualification  | Not implemented; captured blockers only                            |
| M8-07 rollback rehearsal                               | Not implemented                                                    |

## Verification

Run the focused migration suites with:

```sh
node --test tests/migration.test.ts tests/migration-validation.test.ts tests/migration-consumers.test.ts tests/migration-cli.test.ts
```

Then run `pnpm verify`. The tests use real temporary Git repositories and controlled provider responses; captured consumer evidence is not live hosted qualification.
