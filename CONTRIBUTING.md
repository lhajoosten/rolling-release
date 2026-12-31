# Contributing

Use the Node version in `.node-version` and the exact pnpm version in `package.json`. Install with `pnpm install --frozen-lockfile`.

Run the canonical verification suite:

```sh
pnpm verify
```

`verify` is an alias for `check`, which runs:

1. `pnpm check:format`
2. `pnpm check:lint`
3. `pnpm check:types`
4. `pnpm check:architecture`
5. `pnpm test`
6. `pnpm build`
7. `pnpm docs:build`

Use `node --test tests/<file>.test.ts` for a focused test. Keep meaningful behavioral coverage at the lowest suitable level and include failure and edge cases.

## V2 M1 architecture

M1 keeps the read-only doctor and adds a read-only deterministic release planner. The implementation is a strict TypeScript modular monolith:

- `src/domain/` owns pure release, version, configuration and doctor rules. It must not import Node IO, adapters, application or CLI modules.
- `src/ports/` owns read-only capability contracts. It must not depend on adapters, application or CLI code.
- `src/application/` orchestrates doctor use cases through ports. It must not import adapters or CLI code.
- `src/adapters/` owns Git, Source, GitHub, shared HTTP, registry, workspace, CI and clock effects. It must not depend on CLI code.
- `src/cli/` owns argument parsing, dependency composition and output formatting. `src/cli.ts` is the executable entrypoint.

`pnpm check:architecture` enforces these rules with dependency-cruiser `18.9.1`. The locally pinned `17.3.8` line cannot scan TypeScript `7.1.2`, so M0 uses the compatible pinned version rather than weakening the TypeScript gate. `.lint-gate/policy.json` mirrors the architecture roots for the hosted lint gate.

The pure V1.3.3 release and version transforms live in `src/domain/release/` and `src/domain/versions/`. Filesystem-dependent V1 workspace glue was retired rather than copied into the domain. Do not add a second provider lifecycle or reintroduce legacy orchestration into the V2 baseline.

## Doctor scope

`release-log doctor` is read-only. It reports provider capability, protected `main` and `v*` policy, `release/next` write scope, CI identity, source-pin reachability, baseline, manifests, registry readiness and legacy review state with exact blocker codes. It must not mutate Git, forge or registry state, and it must not emit secret values.

## Release-plan scope

`release-log plan` is read-only. It combines an exact local first-parent Git range with captured typed evidence or a bounded live Source/GitHub collection, then returns a deterministic planned, pending, no-release or blocked result with a SHA-256 digest. It must not mutate Git, forge or registry state, infer breaking changes from prose or render PR title/body content. The planner does not read the wall clock; live collection obtains its date from the injected clock and captured replay uses the frozen evidence date. Proposal writes belong to later milestones.

Tests use temporary Git repositories, controlled loopback HTTP responses, captured credential-free fixtures and synthetic registry data. Never use production credentials or perform hosted writes to exercise local tests.

## Historical migration scope

`release-log migrate --dry-run` is read-only. It verifies legacy review and proposal evidence, exact historical landing mappings, an explicit baseline, and changelog digests without mutating refs, tags, releases, or historical files. The `--consumers` mode evaluates captured pin/lock evidence and always reports `live: "not-performed"`.

Live consumer qualification, hosted migration writes, canary rollout, and rollback rehearsal remain outside the current implementation. See [the M8 historical adoption contract](docs/v2/m8-historical-adoption.md) for commands, schemas, states, and acceptance coverage.

Open development pull requests in TanStack Source with `src`. Use the scoped Conventional Commit title required by [AGENTS.md](AGENTS.md). Add a `Required action:` line to the description when release readers need to act.
