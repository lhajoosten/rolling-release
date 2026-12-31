# M1 deterministic release-plan contract

`release-log plan` is the read-only V2 planning entry point. It combines the exact local first-parent Git history with captured typed evidence or bounded live Source/GitHub collection and returns a stable JSON plan. It never writes to Git, the forge or a registry, never reads the wall clock in the planner and never calls a model.

```sh
node src/cli.ts plan \
  --repository <owner/name> \
  --root <checkout> \
  --evidence <path> \
  --json
```

The command exits `0` for `planned`, `pending` and `no-release` results. It exits `1` for `blocked` results. `--json` prints the complete versioned result; the default output is a concise human summary.

```sh
node src/cli.ts plan \
  --repository <owner/name> \
  --root <checkout> \
  --live \
  --json
```

`--live` and `--evidence` are mutually exclusive. Live collection uses GET-only Source or GitHub reads, the provider's separate read-only token, and `TSS_FORGE_URL` or `GITHUB_API_URL` for a controlled API root; it never uses writer credentials. The collection clock supplies the evidence date, while captured replay retains its frozen date and provider. See [M7 GitHub parity](./m7-github-parity.md) for provider selection and qualification limits.

## Evidence contract

The evidence file is schema `1`. It records native provider facts that the planner cannot infer safely from Git alone. M3 validates and consumes captured facts and can collect the same contract live; M4 owns proposal writes.

```json
{
  "schema": 1,
  "repository": "acme/widget",
  "provider": "source",
  "releaseBranch": "main",
  "producer": "<full Git object ID>",
  "source": "<full Git object ID>",
  "date": "2026-12-30",
  "publishedReleases": [
    {
      "tag": "v1.2.3",
      "targetOid": "<full Git object ID>",
      "draft": false,
      "prerelease": false
    }
  ],
  "pullRequests": [
    {
      "number": 41,
      "state": "merged",
      "commitCount": 1,
      "base": {
        "repository": "acme/widget",
        "ref": "main",
        "sha": "<full Git object ID>"
      },
      "head": {
        "repository": "acme/widget",
        "ref": "feature-export",
        "sha": "<full Git object ID>",
        "tree": "<full Git object ID>"
      },
      "landingKind": "squash",
      "landings": ["<full Git object ID>"],
      "originalCommits": [
        {
          "sha": "<full Git object ID>",
          "subject": "feat(export): add CSV export",
          "author": "alice",
          "gitAuthor": {
            "name": "Alice Example",
            "email": "alice@example.invalid"
          },
          "parents": ["<full Git object ID>"],
          "tree": "<full Git object ID>",
          "corroboration": { "kind": "local-git" }
        }
      ],
      "requiredAction": null
    }
  ]
}
```

Every Git ID must be a full lowercase SHA-1 or SHA-256 OID and must match the inspected repository's native object format. Abbreviated, mixed-format, wrong-repository or malformed IDs block the plan. `producer` identifies the captured evidence producer and is bound into the plan result and digest. `commitCount` must equal the complete original-commit footprint.

Original commits use `local-git` corroboration when their objects are present in the inspected repository; the planner re-reads and compares each object's tree, parents, author and subject. When an object is unavailable locally, `captured` corroboration must contain the exact captured Git commit object as bounded lowercase hex. The planner recomputes its native Git object ID and parses the captured object before accepting its fields, so captured evidence remains independently verifiable without a live provider call.

The inspected checkout's `origin` must point to the evidence repository on `source.tanstack.com` over HTTPS or SSH. Configuration and historical changelog bytes are read from the evidence source revision, not from a possibly dirty working tree. Only an absent path permits a default. Git read failures, non-regular files and invalid UTF-8 block planning with `GIT_UNAVAILABLE`. The Git adapter limits each command to 10 seconds and 16 MiB of output. Tag discovery uses exact `refs/tags/...` names, so similarly named branch refs cannot become release baselines.

## Live provider collection (M3 and M7)

Live collection resolves the exact baseline-to-source range before association, excludes PRs whose native landing is outside that range, and applies the same applicable-evidence filter during captured replay. It normalizes repository, PR, commit, landing and release identities, requires complete native commit evidence, and corroborates the exact local Git graph before planning. Malformed native landing evidence is never silently discarded. It rejects malformed or truncated responses, conflicting duplicates, unsafe or repeated cursors, wrong repositories/bases/heads and unsupported write operations. Retries have per-call timeouts, a monotonic total budget, bounded backoff/jitter, Retry-After handling, exact HTTP 200 success checks and retries for transient body-consumption failures; pagination and record counts are bounded (defaults: 100 pages and 10,000 records, with smaller positive limits available through the collection port).

The Source adapter remains read-only: draft creation and publication are not enabled, and PR edit, close and namespace operations fail closed. The GitHub adapter is also read-only and returns `unsupported` for every write operation. The observation-only Source CAS proxy exposes only `check` and returns exact, stale or wrong-scope decisions; it has no write method. These fixtures do not claim a live hosted qualification or hosted SHA-256 support; SHA-1 and SHA-256 are tested with local Git fixtures and controlled provider responses.

## Decisions

- **Baseline:** the highest reachable strict `vX.Y.Z` tag wins after exact `refs/tags/...` discovery, tag peeling, version ordering and ancestry verification. Older unreachable historical tags do not override that reachable baseline. Every published stable record must match the peeled commit of its own local tag, including versions below the baseline. A higher unreachable tag, ambiguous reachable stable history or conflicting published record blocks. With no stable tag, reviewed `startSha` is the exclusive baseline. The first releasable version defaults to `0.1.0`.
- **Membership:** the exact first-parent range from baseline to source must be covered once by verified native landings. Squash, merge, stacked-squash and explicit rebase mappings are supported. Stack membership is derived from the preceding verified head/base relationship, never from commit count. Every original commit must have a complete, corroborated footprint. Each ordinary claimed base must be verified in the landing ancestry before it can bound the original history; explicit stacked PRs continue from the preceding verified head. Original commits already reachable from the pre-landing history block as contradictory evidence, so an older claimed base cannot reintroduce released changes. Local histories are additionally checked against the exact Git range; captured and forked histories must form a verified parent graph from the verified base to the head, so a supplied commit count alone cannot establish completeness. Merge and squash histories may include sibling commits joined by a merge. Each verified non-merge commit contributes once. Rebase mappings require a linear chain and bind each landing to its original tree. Original commit identity, not subject text or timestamps, deduplicates content. Missing, ambiguous or contradictory association blocks with a typed reason.
- **Version:** `feat` is minor; `fix`, `perf` and `revert` are patch; an explicit `!` is major, or minor before `1.0`. The highest impact wins. Documentation and maintenance alone remain pending. Reviewed `targetMajor` can request the next major, including `1.0.0`. Unknown classifications block; breaking intent is never inferred from prose.
- **Notes:** only verified original commit subjects are rendered. PR titles and raw bodies are not evidence fields; live association never derives a required action from a body. Captured evidence may carry an explicit `requiredAction` value. Entries use canonical provider-specific PR links and verified authors. The fixed structure is `[vX.Y.Z] - [YYYY-MM-DD]`, a `---` separator, a deterministic descriptive `Summary` composed from approved subjects, `What changed` with Features, Bugfixes, Documentation and Maintenance, then `Breaking changes` and optional `Required actions`. Literal input is escaped. When a historical changelog exists, its bytes are preserved after the new section.

## Determinism and limits

Identical evidence, source-revision configuration and Git state produce byte-identical output. The planner canonicalizes the applicable pull requests, published records and non-rebase originals before computing the digest; out-of-range PRs are excluded in both live and captured modes. Rebase mappings and Git parent lists retain their order. Changes are ordered by PR number and original commit ID. The producer, baseline and source metadata are part of the canonical inputs and digest. The date is frozen in the evidence; the planner does not use `Date.now()`, random ordering or provider response order.

Captured replay is offline and retains the evidence provider. Live collection is read-only but requires complete local Git corroboration. Neither path claims hosted SHA-256 qualification, proposal writes, tagging, publication or AI normalization. The planner does not reconstruct deleted or unavailable original Git objects: when captured metadata cannot prove the complete parent graph, the plan blocks with structured evidence instead of inferring missing work. Invalid historical subjects remain blocked until the separately reviewed normalization milestone supplies frozen, validated evidence.

## Acceptance coverage

The executable scenario IDs map to the milestone acceptance criteria:

| Criterion | Primary executable coverage                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| RR-004    | `tests/release-plan-review.test.ts`, `tests/release-plan-cli.test.ts`, `tests/release-git-adapter.test.ts` and `tests/release-git-records.test.ts`                             |
| RR-005    | `tests/release-plan-cli.test.ts`, `tests/release-plan-review.test.ts`, `tests/release-plan.test.ts`, `tests/release-git-adapter.test.ts` and `tests/git-commit-object.test.ts` |
| RR-006    | `tests/release-plan-review.test.ts`, `tests/release-plan.test.ts` and `tests/release-plan-cli.test.ts`                                                                         |
| RR-007    | `tests/release-plan.test.ts` and `tests/release-plan-review.test.ts`                                                                                                           |
| RR-008    | `tests/release-plan-review.test.ts`, `tests/release-plan.test.ts`, `tests/release-plan-cli.test.ts` and `tests/integration/package.integration.test.ts`                        |
| RR-014    | `tests/source-forge-contract.test.ts`, `tests/source-forge-adapter.test.ts`, `tests/collect-release-evidence.test.ts`                                                          |
| RR-015    | `tests/forge-association.test.ts`, `tests/source-forge-contract.test.ts`, `tests/collect-release-evidence.test.ts`                                                             |
| RR-016    | `tests/source-http.test.ts`, `tests/source-http-budget.test.ts`, `tests/source-forge-contract.test.ts`, `tests/collect-release-evidence.test.ts`                               |
| RR-017    | `tests/forge-write-policy.test.ts`, `tests/source-forge-contract.test.ts`, `tests/release-plan-cli.test.ts`                                                                    |
| RR-018    | `tests/collect-release-evidence.test.ts`, `tests/release-plan-cli.test.ts`, `tests/cli.test.ts`, `tests/source-cas-proxy.test.ts`                                              |
