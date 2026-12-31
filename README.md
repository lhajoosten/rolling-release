# Rolling Release

Rolling Release is a deterministic, PR-based release tool. Its V2 work begins from the frozen, published V1.3.3 behavior and rebuilds the release lifecycle as a strict TypeScript modular monolith.

> **V2 M8 status:** this branch provides the V1.3.3 evidence baseline, strict modular boundaries, read-only `doctor`, `plan`, and `migrate` commands, proposal/publication/image reconciliation, and Source/GitHub provider parity. M8 verifies historical adoption without changing existing refs or changelog bytes. Hosted writes, publication, OCI and hosted SHA-256 guarantees, live consumer qualification, hosted migration writes, canary rollout, and rollback rehearsal remain unqualified.

![Rolling Release prepares a release PR with a changelog and tags the merged commit.](docs/assets/rolling-release-header.webp)

The published V1.3.3 baseline remains available at its existing tag and container coordinates:

```sh
docker pull lhajoosten/rolling-release:v1.3.3
```

## Current commands

The V2 CLI exposes read-only inspection and explicitly gated write commands:

```sh
node src/cli.ts doctor --repository lhajoosten/rolling-release
node src/cli.ts doctor --repository lhajoosten/rolling-release --json
node src/cli.ts plan --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --json
node src/cli.ts plan --repository lhajoosten/rolling-release --live --json
node src/cli.ts migrate --dry-run --repository lhajoosten/rolling-release --mapping ./legacy-mappings.json --observation ./legacy-observation.json --json
node src/cli.ts migrate --dry-run --repository lhajoosten/rolling-release --start-sha <full-commit-oid> --json
node src/cli.ts migrate --dry-run --repository lhajoosten/rolling-release --consumers ./consumer-pins.json --json
node src/cli.ts propose --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --output ./proposal-output --json
node src/cli.ts propose --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --write --enable-writes --json
node src/cli.ts publish --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --input ./publication-input.json --enable-writes --json
node src/cli.ts image --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --input ./image-input.json --enable-writes --json
```

`doctor` reports provider capabilities, `main` and `v*` policy, proposal-branch write scope, CI identity, source-pin reachability, release baseline, manifests, registry readiness and legacy review state. It exits `0` when the report is ready and `1` when it is blocked. It never writes to Git, the forge or a registry, and it never prints credential values.

`plan` computes a deterministic release plan from an exact local Git history and either a captured typed evidence file or a bounded live Source/GitHub read (`--live`). It exits `0` for planned, pending and no-release results and `1` for blocked results. It never writes to Git, the forge or a registry. See [the release-plan contract](docs/v2/m1-release-plan.md) for the evidence schema and operational limits.

`migrate --dry-run` verifies legacy proposal state, exact historical mappings, an explicit baseline and historical changelog identities without writing. The `--consumers` mode evaluates captured pin/lock evidence only and reports `live: "not-performed"`. See [M8 historical adoption and migration](docs/v2/m8-historical-adoption.md) for evidence schemas, states and operational limits.

Repository resolution is explicit-first:

1. `--repository <owner/name>`
2. `ROLLING_RELEASE_REPOSITORY`
3. `TSS_REPO`
4. `ROLLING_RELEASE_SOURCE_REPOSITORY`
5. `GITHUB_REPOSITORY` (GitHub provider only)

Set `ROLLING_RELEASE_PROVIDER=source|github` explicitly, or let GitHub Actions select GitHub from `GITHUB_ACTIONS=true` and `GITHUB_REPOSITORY`. The Source adapter is read-only. Doctor uses `TSS_TOKEN` only when present; live planning uses the separate optional `TSS_READ_TOKEN` and never the writer token. GitHub reads use `GITHUB_TOKEN` or `GH_TOKEN` only for GET requests. Both providers accept alternate API roots through `TSS_FORGE_URL` and `GITHUB_API_URL` for controlled testing. Image probing is skipped unless `.rolling-release/config.json` sets `publishImage: true`; configured destinations and authorization then come from `ROLLING_RELEASE_REGISTRY_REPOSITORY` and `ROLLING_RELEASE_REGISTRY_AUTHORIZATION`, with the legacy Source OCI variables as fallbacks.

## Preserved deterministic behavior

The pure V1.3.3 release core remains under `src/domain/`:

| Merged PR title                                   | Effect from `v1.2.3`                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `feat(export): add CSV export`                    | Minor → `v1.3.0`                                                        |
| `fix(export): retain export settings`             | Patch → `v1.2.4`. Performance improvements and reverts also bump patch. |
| `feat(api)!: remove the old endpoint`             | Major → `v2.0.0`. A breaking change before 1.0 bumps minor.             |
| `docs: explain exports` or `chore: update checks` | Waits for the next releasable batch.                                    |

The highest bump in a batch wins. Release membership is derived from Git history rather than forge response or merge order. Later milestones expose these rules through the read-only planner and proposal lifecycle.

## Architecture and evidence

- `src/domain/` contains pure release, version, configuration, doctor and migration evaluation logic.
- `src/ports/` contains read-only capability contracts.
- `src/application/` orchestrates doctor and migration use cases without importing adapters or CLI code.
- `src/adapters/` contains Git, Source, GitHub, shared HTTP, registry, image, workspace, CI and clock boundaries.
- `src/cli/` parses arguments, composes injected ports and formats output.
- `pnpm check:architecture` enforces the boundary rules with dependency-cruiser.

RR-001 evidence is recorded in [the V1.3.3 baseline](docs/v2/baseline-evidence.md), [the whole-codebase inventory](docs/v2/v1-inventory.md) and `tests/fixtures/captured/`. The captures cover the required Source PRs, policies, consumer pins and public GitHub flows while explicitly recording unverified private, hosted SHA-256 and OCI claims. RR-004–RR-008 are documented in [the M1 release-plan contract](docs/v2/m1-release-plan.md); M7 provider parity and its qualification limits are documented in [M7 GitHub parity](docs/v2/m7-github-parity.md); [M8 historical adoption and migration](docs/v2/m8-historical-adoption.md) records legacy evidence, consumer qualification and remaining operational gaps.

Historical V1 guides remain under `docs/` for reference. They describe the published V1.3.3 lifecycle, not commands available on this V2 branch.

## Development

Use Node 26 and pnpm 12.31.0:

```sh
pnpm install --frozen-lockfile
pnpm verify
```

`pnpm verify` runs formatting, type-aware lint, strict TypeScript, architecture checks, the test suite with coverage, CLI compilation and the documentation build. See [CONTRIBUTING.md](CONTRIBUTING.md) for focused tests and contribution rules.
