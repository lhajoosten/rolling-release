# V1.3.3 baseline verification evidence

Frozen record for issue #281 (RR-001). Captured before any legacy production
source was removed on the V2 branch. Evidence distinguishes verified runs from
unverified claims.

## Frozen revisions

| Ref              | Revision                                   | Role                                            |
| ---------------- | ------------------------------------------ | ----------------------------------------------- |
| `v1.3.3` (tag)   | `708f7d540a9614c2ec0f301c0422f4cb074b310d` | Published V1 release baseline (lightweight tag) |
| `main` at freeze | `ab17f9f88d91d0f07675d4d8d65c4bc56d95e7da` | Source main, 1 commit after `v1.3.3` (#280)     |
| V2 branch point  | `ab17f9f88d91d0f07675d4d8d65c4bc56d95e7da` | `feat/281-v2-m0-baseline-architecture` base     |

`#280` (the only commit after the tag) changes `README.md` only, so the tag and
main are behaviorally identical. Tags, `main` and published history are never
rewritten; the V2 branch isolates all V2 changes.

## Toolchain (verified)

- Node `v26.15.1` (`.node-version`; engines `>=26.13.0 <27`)
- pnpm `12.31.0` (`packageManager`; engines pin exact)
- Locked dependencies via `pnpm install --frozen-lockfile` (supply-chain
  policies pass), including oxfmt `0.77.0`, oxlint `1.92.0`, TypeScript
  `7.0.2`, commitlint `21.3.0`, lefthook `2.2.2`.

## Verification runs (2026-12-30, at `main@ab17f9f`)

| Check              | Command             | Result                                                                                                                                                                                                                                                    |
| ------------------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Formatting         | `pnpm check:format` | **FAIL** — `README.md` table misalignment introduced by `#280`. Repaired on the V2 branch in `4404f64` (never on `main`). At tag `v1.3.3` the same check **passes** (verified in a clean clone at `/tmp/opencode/rr133`).                                 |
| Lint               | `pnpm check:lint`   | PASS (exit 0)                                                                                                                                                                                                                                             |
| Types              | `pnpm check:types`  | PASS (exit 0)                                                                                                                                                                                                                                             |
| Source integration | `pnpm test:source`  | PASS — 39 tests against `lhajoosten/lint-gate` context + 10 tests against `lhajoosten/upkeep-bot` context, 0 failures (deterministic contract tests against a stub forge; not live reads)                                                                 |
| Unit/integration   | `pnpm test`         | PASS — 210 tests, 209 pass, 0 fail, 1 skipped. Coverage: 88.53% line / 81.43% branch (all files). The skipped test is `tests/source-oci.integration.test.ts`, gated on `destination`/`authority` registry environment variables that are not set locally. |
| CLI build          | `pnpm build`        | PASS (exit 0)                                                                                                                                                                                                                                             |
| Docs build         | `pnpm docs:build`   | PASS (exit 0)                                                                                                                                                                                                                                             |

**Real captured failure:** the published `main` HEAD did not pass its own
formatting gate at freeze time. This is recorded, not silently fixed on `main`;
the repair lives on the V2 branch as a reviewed commit.

## Hook enforcement (verified)

- lefthook `pre-commit` (format staged files, then full `pnpm check`) and
  `commit-msg` (commitlint) are installed in `.git/hooks` and ran on every V2
  branch commit. No hook was bypassed.
- Pre-switch policy check: `v1.3.3` set `scope-empty` to `[2, "always"]`, so
  the unscoped subject `chore: ...` was accepted and the scoped
  `chore(scope): ...` rejected. Post-switch policy check on the V2 branch:
  `f59cd45` set `scope-empty` to `[2, "never"]`, so unscoped is rejected and
  `type(scope): ...` and `type(scope)!: ...` accepted.

## Live vs mock distinction

- Verified local (deterministic): `pnpm test:source` runs the V1 Source
  contract tests (`integrations/source/*.test.mjs`) against a stub forge
  boundary (`TSS_FORGE_URL=http://runner.invalid/api/v1`). They passed with
  the Source CLI absent and network access restricted; they are not live reads
  of the Lint Gate or Upkeep-bot repositories, and their Git ancestry checks
  run against ephemeral `mkdtemp` fixture repositories rather than this
  repository's real history. All unit/integration tests likewise use temporary
  Git repositories, controlled GitHub responses and synthetic registry data
  (per CONTRIBUTING).
- Not verified at freeze (explicitly): real GitHub provider flows (no
  credentials exercised locally), hosted SHA-256 repositories, OCI registry
  publication (env-gated test skipped), and the consumer repositories.
  Product Tree #497 and imported metadata behavior remain unresolved until
  evidence is approved (#281 RR-001, #289 RR-037).

## Unmerged local work preserved

The local branch `fix/source-proposal-refresh` (`2b77f410ff9e8d4231510160fc0f521d8341984a`)
is not merged into `main`. It is user-owned work; it is untouched by this
milestone and must not be deleted or rewritten.
