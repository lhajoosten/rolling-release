# Rolling Release on Source

The repository's workflow at `.source/workflows/rolling-release.ts` plans from native Source main. It can also run manually from main. When Source grants the run protected trust, it can create a draft using the native job token. Other runs only plan.

## Migrated release boundary

The existing Git tag `v1.2.0` at `1319b2c6e9e7fc74cd2d63184635aef99546ddc7` is the stable boundary. Source does not need a corresponding native release record to plan the next version. The local stable refs must match Source. The planner checks every first-parent landing against its native merged PR, including the exact base, Git tree, and second parent for a two-parent merge. Commit subjects supply PR number hints. Set `ROLLING_RELEASE_SOURCE_PULLS` to a comma-separated complete list if a subject omits its PR number.

At Source main `42df8269df0d1a8774a8bfa6d5a6977fc20038db`, the plan is **v1.3.0** and includes PRs #246, #248, #249, #250, and #251.

To inspect the current plan locally, run this from an up-to-date complete Source checkout of main with its tags:

```sh
ROLLING_RELEASE_SOURCE_MODE=self-consumer \
ROLLING_RELEASE_SOURCE_REPOSITORY=lhajoosten/rolling-release \
ROLLING_RELEASE_PRODUCER_SHA="$(git rev-parse HEAD)" \
node src/cli.ts source-preview
```

## Create the native draft

1. Enable native rules on `main` requiring PRs, up-to-date branches, and linear history. A main push or manual run can then receive protected trust.
2. If the imported `release/next` ref still exists, confirm its exact SHA before retiring it. The original ref was `6a6c4cc33f6513e1746115b479051af4b5dce4d0`, the `rolling-release-log[bot]` head from [PR #245](https://source.tanstack.com/@lhajoosten/rolling-release/pull/245), with the same tree as the tagged v1.2.0 landing. An occupied ref with different content blocks the writer.
3. Run **rolling-release** from main if no push has already run it. The writer uses Source's job token and declares permission to push only `release/next` and open PRs. It creates a draft and reuses an exact existing proposal without changing its draft state. Source CI opens the PR. No Source app installation or app secret is needed for this workflow.

## Refresh the same proposal

When main advances, an outdated proposal stops the job. Run the preview again against the current main. Preserve the open Source CI PR and its draft or ready state. A reviewed refresh commit must use current main as first parent and the previous proposal tip as second parent. Its subject must be the new proposal title. Use the complete generated tree, including the new source and producer in the review record. Update the same PR title and body to the exact generated title and Markdown. Use a normal fast-forward push only.

The protected job checks the native PR author, branch, live base and head, and exact text. It compares the entire refreshed tree with its own deterministic result and independently rebuilds the previous proposal from merged Source PRs. It confirms the PR and refs again before returning the existing number. It does not update PR text, create a second draft, or change the publication rule that the landing must have one parent. A maintainer still needs to review and merge the proposal.

## Separate app pilot

The protected self-consumer uses only the native job token. For the separate operator-run disposable pilot, the default app exchange still requires a single picked repository. If the owner shares that installation, reconcile repository IDs independently and set `ROLLING_RELEASE_SOURCE_PICKED_REPOSITORIES` in the protected operator context to the complete comma-separated list of approved same-owner `owner/name` values including the pilot. The response must match exactly. This setting changes neither the permitted pilot write target nor the five grants. Never set it from job input, a token response or consumer files.

## Enable publication separately

The publication job is disabled. To enable it in a later reviewed change, protect stable tags with `v*` and configure the private OCI repository and protected Docker runner from [the Source pilot runbook](./source-pilot.md). This repository has `publishImage: true`, so publisher activation requires `ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION` for the registry. The publisher uses protected main pushes, skips CI direct pushes, and validates the exact one-commit landing and generated files before tagging or publishing.
