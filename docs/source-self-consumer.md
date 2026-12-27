# Rolling Release on Source

The repository's workflow at `.source/workflows/rolling-release.ts` runs a read-only plan from native Source main. It can also run manually from main. The checked-in plan declares no secrets and no write permissions.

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

## Enable the native writer

1. Review and enable native rules on `main` requiring PRs, up-to-date branches, and linear history. Protect stable tags with the `v*` tag rule. The publisher uses Source's protected main push event and skips CI direct pushes.
2. Install the existing Rolling Release Source app on this repository with the existing five grants: `contents:read`, `contents:write`, `pulls:read`, `pulls:create`, and `surfaces:write`. Supply its installation ID as `ROLLING_RELEASE_SOURCE_INSTALLATION` and its app secret as the protected `ROLLING_RELEASE_SOURCE_APP_SECRET`. Permit the secret only for the canonical Source API host, `source.tanstack.com`. The app token may act on this repository alone.
3. Decide whether to retire the imported `release/next` ref. It still points at `6a6c4cc33f6513e1746115b479051af4b5dce4d0`, the `rolling-release-log[bot]` head from [PR #245](https://source.tanstack.com/@lhajoosten/rolling-release/pull/245). The plan verifies that head has the same tree as the tagged v1.2.0 landing. Its presence blocks creation of a new draft. An owner can remove it in Source after confirming this exact SHA still matches. If it has changed, inspect the new ref before proceeding.
4. This repository has `publishImage: true`. Set the reviewed private OCI repository, protect its registry credential as `ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION`, and verify protected Docker availability as described in [the Source pilot runbook](./source-pilot.md). Review the workflow change that sets `writesEnabled` after these prerequisites are in place.

A trusted main run can then create the app-authored draft `release/next` PR. The writer creates the ref only if absent and reuses an exact matching proposal without changing its draft state. An authorized maintainer marks it ready and merges it through Source. The publisher checks that exact one-commit landing and its generated files before it tags and publishes. When merging, select Source's branch cleanup if available so the next proposal can create a fresh ref.
