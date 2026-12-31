# Rolling Release

Rolling Release turns merged pull requests into one reviewable stable release. V2 starts from the frozen V1.3.3 behavior and rebuilds the lifecycle as a strict TypeScript modular monolith.

## V2 M1 baseline

M1 provides the captured V1.3.3 evidence, strict domain/application/ports/adapters/CLI boundaries, a read-only doctor and a read-only deterministic release planner:

```sh
node src/cli.ts doctor --repository <owner/name>
node src/cli.ts plan --repository <owner/name> --evidence <path> --json
```

- [V1.3.3 baseline evidence](./v2/baseline-evidence.md)
- [Whole-codebase inventory](./v2/v1-inventory.md)
- [M1 release-plan contract](./v2/m1-release-plan.md)
- [M7 GitHub parity and provider conformance](./v2/m7-github-parity.md)
- Captured regression fixtures: `tests/fixtures/captured/`

Proposal writes, tagging and publication are later milestones. The V1 guides below remain historical references for the published V1.3.3 lifecycle; their workflows and commands are not present on this branch.

## Historical V1 references

- [Consumer setup](./consumer-setup.md)
- [Release workflow operations](./release-workflow.md)
- [Container publication](./container-release.md)
- [Source self-consumer](./source-self-consumer.md)
- [Source pilot](./source-pilot.md)
- [Release contract and examples](./spec/186-release-cycle.md)
