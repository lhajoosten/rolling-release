# Operations and qualification

RR-040–044. MIT. V2 has **no qualified hosted writer or reusable workflow** at this checkpoint. Keep V1 consumers on their reviewed reachable tag. Do not replace their import with a V2 branch. An operator must qualify the final tree independently before rollout.

## Rehearse a read-only job

On Source or GitHub, use a protected checkout with full Git history, original objects, all tags and the verified origin. Install the reviewed production tarball by an independently recorded SHA-256 on Linux x64 glibc with Node 26.13+ (below 27). Run these steps inside the consumer checkout. Use an absolute path for the installed binary. The example uses captured evidence. For live collection, use the correct provider in a trusted runner, replace `--evidence "$evidence"` with `--live` for plan only, and allow read-only native metadata access.

```sh
"$cli" doctor --repository "$repository" --status-json
"$cli" plan --repository "$repository" --evidence "$evidence" --status-json
# Only when planned, with a new output directory outside the checkout
"$cli" propose --repository "$repository" --evidence "$evidence" --output "$new_path" --status-json
```

A no-release result needs no consumer install, build or proposal. A pending result means wait. For a stale source rerun planning on a fresh protected checkout. Preserve the immutable release evidence. Reconcile by re-running the same authorized command on the same identity after checking native state. Never delete, move or overwrite an existing release artifact to recover.

```sh
"$cli" migrate --dry-run --repository "$repository" --status-json
"$cli" publish --repository "$repository" --evidence "$evidence" --input "$landing" --status-json
"$cli" image --repository "$repository" --evidence "$evidence" --input "$image" --status-json
```

The latter two commands are negative controls while writers are unqualified. A successful preview does not authorize writes. Do not expose secrets to PR jobs. Use only these access levels.

| Stage                        | Minimum trusted evidence or authority                                               | Unqualified behavior                       |
| ---------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------ |
| Captured plan                | Local Git, verified evidence read                                                   | Block incomplete or conflicting identity   |
| Doctor, live plan, migration | Read repository, refs, PRs, commits, releases, policies and registry if enabled     | Deny missing capability or incomplete data |
| Local generation             | Isolated scratch and one absent destination, frozen managers                        | No provider credentials                    |
| Protected proposal           | Exact source and atomic create-only ref and draft, consistent readback              | Disabled                                   |
| Manual merge                 | Human, exact head, effective required checks and approvals                          | Never performed by CLI                     |
| Publication                  | Native merge evidence, immutable create-only tag and vendor release, exact readback | Disabled                                   |
| Optional image               | Exact release, isolated build, immutable repository-scoped push and digest pull     | Disabled                                   |

Append `--status-json` as the final option instead of `--json`. Schema 1 preserves exit status. Missing identities are null or empty. Plan ID, baseline and source identify the planning input. Pull numbers come from verified plan changes. Tag and target are evidence, not proof of a completed release. Only published and image-verified confirm their respective stages. No actor names, paths, private descriptions, notes or raw provider errors are exported. Store full `--json` privately.

## Reproducible gates

Run `pnpm install --frozen-lockfile`, `pnpm verify` and `pnpm check:commit-range --from "$base" --to HEAD`. Run `bash scripts/qualify-package.sh` to exercise the production install and native bindings outside the checkout. Run `python3 scripts/benchmark-plan.py "$cli" 101 sha256` with counts 1, 101 and 201 and both Git formats. Use a new process for each plan. The second run reorders the evidence and must reproduce identical bytes. The fixture makes no API requests or retry waits. Cold means the first invocation on fresh fixture data, without flushing OS caches. Peak child RSS is a Linux high-water mark across that invocation and earlier children.

Measured on the combined review tree with shared CPUs, SHA-256 captured plan. Times are seconds. Regression investigation thresholds on comparable hardware are 5N+13 Git calls, zero network, 256 MiB and 60 seconds per successful invocation up to 201 landings. Investigate sustained regressions before changing limits. These are not permission to omit evidence.

| Landings |  First | Replay |  Git | Input / output bytes |
| -------- | -----: | -----: | ---: | -------------------: |
| 1        |  0.840 |  1.496 |   18 |          1675 / 2328 |
| 101      | 12.053 | 15.168 |  518 |        97257 / 72668 |
| 201      | 22.346 | 18.988 | 1018 |      193157 / 144068 |

Freeze the issue #290 A01–C09 scenarios at review. Record exact commit, tree, package hash, CLI results, coverage, fault transitions and provider evidence separately. Fixtures cannot qualify provider writes. The V1 import, runtime and native lock changes were replayed and rolled back to identical Git trees on Lint Gate #178, Product Tree #516 and Upkeep #300. A hosted V2 migration still needs a reachable provider workflow, exact Source lock validation, live permissions, a consumer-specific replay and approved rollback. Private consumers, native write races, image pulls, production publication and owner approval remain gates.
