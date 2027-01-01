# Rolling Release

Rolling Release turns merged pull requests into one reviewable stable release. V2 starts from the frozen V1.3.3 behavior and rebuilds the lifecycle as a strict TypeScript modular monolith.

## V2 M8 status

M8 adds read-only historical adoption and migration dry-runs to the existing V2 lifecycle:

```sh
node src/cli.ts doctor --repository <owner/name>
node src/cli.ts plan --repository <owner/name> --evidence <path> --json
node src/cli.ts migrate --dry-run --repository <owner/name> --mapping <path> --observation <path> --json
```

- [V1.3.3 baseline evidence](./v2/baseline-evidence.md)
- [Whole-codebase inventory](./v2/v1-inventory.md)
- [M1 release-plan contract](./v2/m1-release-plan.md)
- [M7 GitHub parity and provider conformance](./v2/m7-github-parity.md)
- [M8 historical adoption and migration](./v2/m8-historical-adoption.md)
- Captured regression fixtures: `tests/fixtures/captured/`

The V1 guides below remain historical references for the published V1.3.3 lifecycle; their workflows and commands are not present on this branch.

## Historical V1 references

- [Consumer setup](./consumer-setup.md)
- [Release workflow operations](./release-workflow.md)
- [Container publication](./container-release.md)
- [Source self-consumer](./source-self-consumer.md)
- [Source pilot](./source-pilot.md)
- [Release contract and examples](./spec/186-release-cycle.md)

[Operations and qualification](./v2/m9-operations.md)

[Optional extension contracts](./v2/m10-extensions.md)

[Optional subject normalization](./v2/optional-normalization.md)
