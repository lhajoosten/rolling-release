# V1.3.3 whole-codebase inventory (RR-001)

This disposition map was written after capturing the V1.3.3 evidence and before
removing legacy implementation on `feat/281-v2-m0-baseline-architecture`.
`main`, existing tags, branch protections and the user-owned
`fix/source-proposal-refresh` branch are not rewritten.

Frozen reference: `v1.3.3` = `708f7d540a9614c2ec0f301c0422f4cb074b310d`.
Source `main` at freeze = `ab17f9f88d91d0f07675d4d8d65c4bc56d95e7da`.
See `docs/v2/baseline-evidence.md` for baseline runs and toolchain.

## CLI and scripting entrypoints

| Entrypoint                                                            | V1 behavior                                                                           | V2 M0 disposition                                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/cli.ts` (`--help`, `--version`)                                  | Lists legacy release commands; prints package version.                                | Rewritten as a typed CLI in `src/cli/`; M0 exposes `doctor`, `--version`, `--help`.      |
| `src/cli.ts` `preview`, `propose`, `refresh`, `check-proposal`        | GitHub release proposal preview/write/refresh/validation.                             | Removed; reimplemented in later V2 milestones.                                           |
| `src/cli.ts` `promote`, `publish`                                     | GitHub tag/release publication and image publication.                                 | Removed; reimplemented in later V2 milestones.                                           |
| `src/cli.ts` `backfill`                                               | Historical changelog backfill through GitHub PRs.                                     | Removed; deferred to V2 M10 (RR-046).                                                    |
| `src/cli.ts` `source-preview`, `source-check-landing`                 | Source read-only planning and landing verification with installation/app credentials. | Removed; clean-slate planning lands in M1/M3.                                            |
| `src/cli.ts` `source-propose`                                         | Source proposal writer for the private pilot.                                         | Removed; immutable proposal lifecycle lands in M4.                                       |
| `src/cli.ts` `source-protected-preflight`, `source-protected-publish` | Protected Source publication path.                                                    | Removed; deterministic read/decide/apply/verify publication returns in later milestones. |
| `scripts/check-pr-title.ts`                                           | Reads a PR title from stdin and reports impact via the V1 core.                       | Retained and pointed at `src/domain/release/core.ts`.                                    |
| `scripts/check-commit-range.ts`                                       | Validates commit subjects with commitlint.                                            | Retained; policy entrypoint unchanged.                                                   |
| `scripts/correct-pr-title.ts`                                         | GitHub App title-correction writer and workflow helper.                               | Retired; V2 commit-first policy makes validation default (RR-035).                       |
| `scripts/resolve-release-producer.ts`                                 | Resolves trusted producer commit for GitHub reusable workflows.                       | Retired with V1 GitHub orchestration.                                                    |
| `scripts/route-release-push.ts`                                       | Classifies push events for GitHub release workflow.                                   | Retired with V1 GitHub orchestration.                                                    |
| `scripts/verify-rehearsal.ts`                                         | Verifies compatibility rehearsal evidence.                                            | Retired with V1 GitHub examples.                                                         |
| `scripts/check-hook.ts`, `scripts/build.ts`                           | Hook full-check runner; TypeScript build wrapper.                                     | Retained and updated for new build entrypoint and static checks.                         |

## Workflows and orchestration

| Path                                                                                                          | V1 behavior                                                                                                      | Disposition                                                                     |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `.github/workflows/release-cycle.yaml`, `release-cycle-caller.yaml`                                           | GitHub push/manual release cycle orchestration.                                                                  | Removed; GitHub parity is V2 M7.                                                |
| `.github/workflows/release-propose.yaml`, `release-promote.yaml`, `release-publish.yaml`                      | Reusable GitHub proposal, tag, release and image jobs.                                                           | Removed; reimplemented in later milestones.                                     |
| `.github/workflows/changelog-backfill.yaml`                                                                   | GitHub historical backfill workflow.                                                                             | Removed; deferred to M10.                                                       |
| `.github/workflows/pr-title.yml`, `pr-metadata.yml`, `.github/actions/correct-pr-title/action.yml`            | PR title validation/correction and metadata workflow.                                                            | Removed; commit-first validation replaces runtime PR-title rewriting.           |
| `.github/workflows/release-quality.yaml`, `release-docs.yaml`                                                 | Reusable verification and docs Pages deployment.                                                                 | Removed with V1 GitHub integration. Local `pnpm verify` and docs build remain.  |
| `.source/rolling-release.ts`, `.source/workflows/rolling-release.ts`, `.source/workflows/upkeep-inventory.ts` | Source native workflow orchestration and provider wrapper.                                                       | Removed; Source-first V2 workflows/entrypoints are rebuilt in later milestones. |
| `.source/CODEOWNERS`, `.source/ISSUE_TEMPLATE/*`, `.source/PULL_REQUEST_TEMPLATE.md`                          | Source governance files.                                                                                         | Retained; repository governance, not release execution.                         |
| `examples/*.ts`, `examples/*.yaml`, `docs/examples/README.md`                                                 | Published V1 GitHub/Source caller and image examples.                                                            | Removed; stale until V2 entrypoints exist.                                      |
| `integrations/source/*`                                                                                       | Node ESM Source consumer shims, image publisher, release draft/publish/preview wrappers, shell helper and tests. | Removed; no second provider lifecycle or duplicate implementation.              |

## Source, adapters and configuration

| Path                                                                                                                                   | V1 behavior                                                                                                                          | Disposition                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `src/release/core.ts`                                                                                                                  | Pure deterministic title parsing, impact, release notes, SemVer and target-major planning.                                           | Pure logic retained and ported to `src/domain/release/core.ts`; a compatibility re-export is required during the base-policy migration. |
| `src/release/title-correction.ts`                                                                                                      | Pure title suggestion from unanimous commit evidence.                                                                                | Retained and ported to `src/domain/release/title-correction.ts`.                                                                        |
| `src/release/version-adapters.ts`, `version-paths.ts`, `npm-version.ts`, `cargo-version.ts`, `uv-version.ts`, `python-requirements.ts` | Pure version/lockfile transforms and parsers; `cargo-version.ts` used `node:path` only for POSIX path math.                          | Retained in `src/domain/versions/`; POSIX path math made local and pure so domain has no Node builtins.                                 |
| `src/release/version-files.ts`, `node-workspace.ts`, `python-workspace.ts`, `poetry-workspace.ts`                                      | Filesystem discovery, symlink checks and workspace glue.                                                                             | Retired from V1; V2 workspace/transactional tree behavior is reimplemented in M2.                                                       |
| `src/controller/config.ts`                                                                                                             | Config parser plus file read helper.                                                                                                 | Pure parser retained in `src/domain/config/release-config.ts`; file reading moves to adapters.                                          |
| `src/controller/*` (other files)                                                                                                       | GitHub/Source proposal lifecycle, runtime writes, backfill, review records, producer selection, remote/local Git and event handling. | Retired; reimplemented behind V2 ports/adapters in later milestones.                                                                    |
| `src/source/*`                                                                                                                         | Source API reader, job context, preview/lifecycle/proposal/publish/self-consumer orchestration.                                      | Retired; Source becomes a read-only-for-doctor adapter in M0 and provider adapter in M3.                                                |
| `src/snapshot/*`                                                                                                                       | Imported PR association and stacked-landing verification.                                                                            | Retired; Git/landing evidence rules return in M1/M3.                                                                                    |
| `src/git.ts`, `src/github.ts`, `src/github-association.ts`                                                                             | Git command wrapper, GitHub API read, association logic.                                                                             | Retired; typed read-only Git port adapter added in M0.                                                                                  |
| `src/registry/*`                                                                                                                       | GHCR/Docker and Source OCI publication.                                                                                              | Retired; independent registry adapter and doctor probe arrive in M0/M6.                                                                 |
| `.rolling-release/config.json`                                                                                                         | Self-release V1 configuration (`publishImage: true`, `targetMajor: 1`).                                                              | Retained; doctor parses it with the shared strict schema.                                                                               |
| `.rolling-release/review.json`                                                                                                         | Last V1 release review record.                                                                                                       | Retained as historical evidence; doctor reports it as requiring explicit migration (RR-036).                                            |
| `.lint-gate/policy.json`                                                                                                               | Strict lint policy with architecture root on legacy `src/release/core.ts`.                                                           | Updated to V2 domain boundaries; the trusted base policy still names the legacy root until this change lands.                           |
| `oxlint.config.ts`, `tsconfig*.json`, `.oxfmtrc.json`, `.editorconfig`                                                                 | Strict TypeScript/OXC/formatting configuration.                                                                                      | Retained; build entrypoint updated; dependency-cruiser added.                                                                           |
| `lefthook.yml`, `commitlint*.mjs`                                                                                                      | Hook format/check/commitlint enforcement.                                                                                            | Retained; commit subjects stay scoped Conventional Commits.                                                                             |

The trusted Lint Gate selects its policy from the base revision. The compatibility
re-export at `src/release/core.ts` therefore remains until this change updates the
base policy; it contains no V1 orchestration.

## Dependencies

| Dependency                           | V1 use                                                              | Disposition                                                          |
| ------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `toml-eslint-parser`                 | Pure TOML parsing for retained version transforms and doctor tests. | Retained.                                                            |
| `yaml`                               | V1 workspace/workflow tests and YAML editing.                       | Removed; no retained V2 runtime or test consumer remains.            |
| `typescript`, `@types/node`          | Strict type checking.                                               | Retained.                                                            |
| `oxlint`, `oxlint-tsgolint`, `oxfmt` | OXC lint/type-aware lint/format gates.                              | Retained.                                                            |
| `dependency-cruiser`                 | RR-042 architecture import boundaries.                              | Added at `18.9.1`; the `17.3.8` line cannot scan TypeScript `7.1.2`. |
| `commitlint`, `lefthook`             | Commit policy and hooks.                                            | Retained.                                                            |
| `vitepress`                          | Documentation build.                                                | Retained.                                                            |
| `@types/eslint`                      | Type declarations required by `toml-eslint-parser@1.0.3`.           | Retained; removing it breaks strict TypeScript checking.             |

## Captured fixture evidence

All captures are under `tests/fixtures/captured/` and are validated by
`tests/fixtures.test.ts`. Captures are read-only provider evidence; they contain
no credentials.

| RR-001 requirement                    | Fixture evidence                                                                                                                                                  | Verified / unresolved                                                                                          |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Source #275, #276, #277, #278         | `source-prs.json` PR metadata, merge commit/tree parents and local commit subjects.                                                                               | Verified captured API plus real local Git commit/tree records at freeze.                                       |
| Lint Gate #175, #177, #178 (and #176) | `source-prs.json` includes #175–#178 meta, native body evidence and local commit evidence.                                                                        | Captured metadata; legacy live context checks are historical baseline only.                                    |
| Upkeep #298, #299, #300               | `source-prs.json` includes #298–#300 metadata and local commits.                                                                                                  | Captured metadata; no V2 adapter consumes it yet.                                                              |
| Product Tree #497 / imported metadata | `source-prs.json` #497 preserves base `feat/github-refresh-exchange` (`6e381fe8…`) mismatch and merge landing; `consumer-pins.json` records manifests/config/pin. | Unresolved: imported metadata baseline is not approved as a release baseline.                                  |
| Untagged consumer bootstrap           | `consumer-pins.json` `lhajoosten/observabot`: zero stable tags, no config, no legacy review record, pin `04f7932a…`, `pyproject.toml`/`uv.lock`.                  | Unresolved: no-tag requires a reviewed exclusive start SHA (RR-004/RR-037).                                    |
| Real GitHub flows                     | `github-flows.json` public `releases`, `pullRequests`, `tags`, `commits` and `releaseLandingCommit`.                                                              | Captured unauthenticated read-only flows; GitHub writes, private repos and credentials are unverified locally. |
| Provider policy/capability            | `source-policies.json` for rolling-release, lint-gate, upkeep-bot, product-tree and observabot: `main`, SHA-1, branch rule with required check and `v*` tag rule. | Captured Source API reads; hosted SHA-256 and OCI publication remain unqualified.                              |

## Unverified assertions and explicit limits

- No live GitHub write, private GitHub API flow or credential path was exercised.
- No hosted SHA-256 Git repository was tested; only SHA-1 Source metadata was captured.
- No OCI registry publication was run in baseline verification; the legacy
  `tests/source-oci.integration.test.ts` was skipped because registry credentials
  were absent.
- Product Tree #497's imported base/landing mismatch and Observabot's untagged
  bootstrap remain unresolved owner decisions; they are evidence, not inferred
  baselines.
- The V1 `pnpm test:source` suite is a deterministic contract test over the
  lint-gate and upkeep-bot contexts using a stub forge
  (`TSS_FORGE_URL=http://runner.invalid/api/v1`) and ephemeral fixture
  repositories; it is not a live Source read and was not run against every
  captured consumer.
- V2 M0 doctor is a read-only preflight slice only. Planning, proposals,
  publication, version-file transforms and GitHub provider writes are later
  milestones and must not be claimed as preserved by this removal.
