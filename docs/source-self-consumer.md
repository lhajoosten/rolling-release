# Rolling Release on Source

> **Historical V1.3.3 reference:** the native Source workflow and preview/proposal commands were removed on the V2 M0 branch. The current Source adapter is read-only and powers `release-log doctor`; planning and writes are later milestones.

The repository's workflow at `.source/workflows/rolling-release.ts` plans from native Source main. It can also run manually from main. When Source grants the run protected trust, it can create a draft using the native job token. Other runs only plan.

## Migrated release boundary

The imported Git tag `v1.2.0` at `1319b2c6e9e7fc74cd2d63184635aef99546ddc7` is the initial stable boundary. Source does not need a corresponding native release record to plan the next version. The local stable refs must match Source. The planner checks every first-parent landing against its native merged PR, including the exact base, Git tree, and second parent for a two-parent merge. The default planner finds native merged PRs by their recorded landing IDs, including squash commits with custom subjects. It paginates the closed PR list in its native order, bounds concurrent detail reads, and retries transient read failures with capped backoff. An updated squash with an older recorded comparison base is accepted only if that base is on first-parent main history and Source identifies the actual Git parent and exact landed tree in the original PR head. Other parent mismatches block planning and name the PR and both commits for migration review. Set `ROLLING_RELEASE_SOURCE_PULLS` only when opting into a complete, explicit PR list for the self-consumer. Both paths verify the full range independently.

The first native release proposal [#254](https://source.tanstack.com/@lhajoosten/rolling-release/pull/254) landed at `a3d5ae058a008a357c2549c99662fccef6bcfebc`. Its original workflow only planned proposals. Use the protected recovery procedure below if that release is still missing.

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

## Stable drafts for Lint Gate and Upkeep

The shared protected workflow opens one draft per release cycle. Its title and body explain how to review the current head. The proposed version, changelog, source and producer commits, and reviewed file digests live in the generated Git tree. A normal main push can refresh an unreviewed draft using a fast-forward commit with current main first and the exact previous proposal head second. The writer independently rebuilds the previous proposal before comparing and advancing the ref.

Enable required approvals and stale-approval dismissal on protected main before using the stable draft protocol. Source CI checks the exact head and stops for a ready draft, existing reviews, or a changed ref. Git compares the old head atomically. Source applies its current-head review requirement if a review or ready-for-review action races with the push. Publication independently verifies the approved merged head, its original Git tree and the regenerated release files.

An older versioned proposal can finish under its historical verification rules. A maintainer must finish or explicitly retire it before using stable drafts for the next cycle.

## Refresh the self-consumer proposal

The Rolling Release self-consumer still uses versioned PR titles and exact generated notes. When main advances, a maintainer must refresh that same PR. The verified refresh commit uses current main first and the previous proposal tip second. Push it as a fast-forward and update the existing title and body to the exact new plan. The protected job independently rebuilds both versions and verifies the resulting PR and refs.

## Separate app pilot

The protected self-consumer uses only the native job token. For the separate operator-run disposable pilot, the default app exchange still requires a single picked repository. If the owner shares that installation, reconcile repository IDs independently and set `ROLLING_RELEASE_SOURCE_PICKED_REPOSITORIES` in the protected operator context to the complete comma-separated list of approved same-owner `owner/name` values including the pilot. The response must match exactly. This setting changes neither the permitted pilot write target nor the five grants. Never set it from job input, a token response or consumer files.

## Publish after a merge

Set the [native tag rule](https://source.tanstack.com/docs/ci/tag-rules) to `v*` and keep the pull-required, current, linear `main` rule. The publisher checks both protections and the repository identity before writing. A maintainer marks the draft ready and squash-merges it. Source runs the protected push workflow. An ordinary merge runs the planner. A change to the review record runs the publisher instead.

The publisher regenerates the release record and all generated files against the sole parent of the landing. It pushes the tag at that landing and verifies the published notes against the reviewed Markdown. A conflicting tag or release stops the job. Check the **publish** job receipt, the tag target and the Source release before treating a version as published.

The Source publisher does not receive registry or GitHub credentials. The trusted delivery controller consumes the protected job’s evidence. See [Docker Hub](#docker-hub).

## Recover the latest merged release

If publication was interrupted or the old workflow ran without a publisher, first confirm the release PR and its exact merged commit. Inspect the latest review record on the first-parent history of protected main. A missing Source tag or release blocks the next proposal and prints the landing SHA.

From the Source CI tab, run **rolling-release** on `main` with `retryLanding` set to the full merged commit SHA. This action can create a real tag and public release. Use it only with release approval. Leaving the input empty runs ordinary planning.

Recovery accepts only the latest release landing on the checked-out current main. It rejects a moved main, a different landing, missing protections, changed generated files or conflicting publication. A matching existing tag resumes publication and a matching completed release is reused. The original private pilot keeps its own fixed recovery target.

## Docker Hub

For Rolling Release itself, use one trusted Linux host with Node 26, Git, GNU tar, curl, flock, Docker Buildx and authenticated Source, GitHub and Docker Hub clients. In the trusted main checkout, set `tag` to the exact approved stable version. Start the App worker with `RR_DELIVER_TAG="$tag" node scripts/source-app-draft.ts "$(git rev-parse HEAD)"`. It rejects a different proposed version, opens the draft and waits for protected publication under an exclusive lock. Keep the host online through review and merge.

To resume an interrupted handoff for that version, run the controller directly.

```sh
flock -n "$HOME/.rr-delivery.lock" node scripts/source-delivery.ts "$tag" --follow
```

The controller waits for the Source release and successful protected main push, then checks the publication log, receipt, App PR, review record, release notes and exact Git tag. It builds the Linux AMD64 image from the landing, checks the CLI offline and publishes only the version tag. It pulls by digest and checks the OCI labels and version before mirroring the tag and notes to GitHub. GitHub main is untouched.

The controller exits after verification. Keep a single registry writer and protect stable version tags against replacement. For interrupted delivery, inspect the failure and restart with the same version. Omit `--follow` for a single attempt. Existing matching publications are verified again. Conflicts or missing evidence stop delivery. Recover while the release is latest and the protected run evidence is retained (up to 90 days).

### Shared Source workflow

Lint Gate and Upkeep import `rollingRelease` from Rolling Release in `.source/workflows/rolling-release.ts`. Pin the module and its runtime checkout to the same full commit. Run `src ci update` and commit the generated `.source/src.lock` with that file. Use `src ci sync` and `src ci plan` in a fresh checkout. The extra checkout supplies Rolling Release's runtime, which a TypeScript workflow import alone does not install.

Run `src ci start rolling-release --ref main -F preview=true` to preview. Run it without inputs to propose one draft. Review the generated files, mark the draft ready and squash-merge with its generated title and PR number. The proposal job can only push the proposal branch and create a PR. Only the publisher can push tags. An ordinary main push creates no image. A manual `imageCheck` with the full published landing tests the image without exporting or publishing it.

### Read-only build plans

For a project that only prepares Docker build metadata, import `releasePlan` from the same pinned module. Supply the Source repository name and an array of images with a name, title, description and optional Dockerfile path. Commit the Source lockfile. No publishing scripts, push triggers, secrets or write permissions are needed.

Run `src ci start rolling-release --ref main` on protected main to produce the three-day `docker-hub-metadata` artifact. The offline job generates `docker-hub.json` with the full commit SHA. Inspect it using `docker buildx bake -f docker-hub.json --print` at that revision. Multiple targets get separate name prefixes.

Product Tree also pins `previewRevision` to the import commit. Use `-F preview=true` to run the read-only release planner instead. The planner verifies the full range against merged PRs. A missing or mismatched landing stops preview without affecting the metadata job.
