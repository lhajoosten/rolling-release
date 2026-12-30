# Set up Rolling Release

> **Historical V1.3.3 reference:** the GitHub workflows, examples and commands described here were removed on the V2 M0 branch. Use `node src/cli.ts doctor` for the current read-only baseline and see `docs/v2/` for the rebuild plan.

Use a GitHub repository whose release branch is `main`. Install a GitHub App with repository contents and pull request write access. Set `RELEASE_APP_ID`, `ROLLING_RELEASE_BOT` (the App login including `[bot]`) and the secret `ROLLING_RELEASE_PRIVATE_KEY`. Allow the publication job to write the repository's GHCR package. [Protect the release branch](#protect-the-release-branch) before enabling writes. Protect `main` for manual publication retries. Make the release workflow the sole writer of version and candidate image tags.

Copy [the release-cycle caller](../examples/release-cycle.yaml) to `.github/workflows/rolling-release.yaml`. It installs both the read-only proposal check and the release cycle. Install the separate manual backfill caller only when needed. The examples pin the published [v0.13.0](https://github.com/lhajoosten/rolling-release/releases/tag/v0.13.0) commit. To upgrade, review the target release and update both workflow references to its full commit SHA in one PR. Update any separate title or backfill callers at the same time. Do not install the older separate release-quality example alongside this caller. For the first release without a stable tag, set `ROLLING_RELEASE_START_SHA` to the reviewed exclusive starting commit. The first releasable batch defaults to 0.1.0. Returning consumers can adopt an existing stable tag.

The release caller reacts to pushes to protected `main`. Use a provider revision that includes this trigger. When upgrading an existing caller, update both provider pins and replace the old merge trigger in the same change. A read-only job resolves the exact pushed commit to a merged PR in the consumer repository before any job requests App credentials. A direct push with no matching PR schedules no release work. GitHub API errors and ambiguous associations stop the run. The provider continues accepting the previous close event for consumers on the older caller.

Use conventional PR titles. A feature bumps minor, a fix, performance improvement or revert bumps patch, and a breaking title bumps major (minor before 1.0). Documentation and maintenance wait for the next releasable batch. An optional single `Required action: ...` line in a PR description appears in the changelog.

Set `RELEASE_LOG_WRITE_ENABLED=false` before installation, and manually dispatch the release cycle without a PR number to preview. Compare the proposed version, PR membership and changes with the reviewed release boundary before enabling writes. Configure the resulting `proposal-check / proposal` check as required for release proposals, coordinating the exact displayed name with branch protection. The caller requests read access for proposal checks and write permission ceilings for release events; the named App secret is forwarded only to the release workflow, which mints a scoped token only for eligible writes. To recover an interrupted publication, dispatch it from protected `main` with the merged release PR number in `retry-pr`; the retry verifies the original landing and existing matching tag, and refreshes the next proposal after publication. If the tag is missing, rerun the original promotion event. Keep the provider pins compatible with the caller when upgrading. After an ordinary PR lands, the App creates a draft release PR or refreshes the existing proposal in its current review state. Mark a draft ready before reviewing its changelog, version changes and captured metadata. Merging it authorizes a tag at the landing, a versioned Docker image and a GitHub Release with the reviewed notes. By default, configure your consumer Dockerfile at the repository root. To publish only a tag and GitHub Release, set `ROLLING_RELEASE_IMAGE_ENABLED=false` before generating the proposal. The proposal records the choice for review, and publication and retries follow that recorded choice even if the variable later changes. Rolling Release itself always requires its image. Inspect the source and digest reported by GHCR when recovering publication.

Run the separate manual changelog backfill to reconstruct historical sections from stable tags and available PR metadata. Review its changelog-only PR. If another PR merges into `main` first, rerun backfill before merging so the proposal includes the current tree. A missing or ambiguous association blocks the rebuild and identifies the affected release.

## Protect the release branch

Keep `RELEASE_LOG_WRITE_ENABLED=false` until you verify these rules. The read-only `pull_request` check loads its workflow from the proposed merge. Someone who can push to the proposal branch could change that workflow and make the required check pass without verifying the proposal.

1. In the consumer repository, go to **Settings → Rules → Rulesets → New ruleset → New branch ruleset**. Name the ruleset and set enforcement to **Active**.
2. Under **Target branches**, include the exact pattern `release/next`. Keep your separate protections and required checks for `main` in place.
3. Under **Bypass list**, select **Add bypass**. Add only the installed release GitHub App and select **Always allow**. The App creates and updates the branch directly, so **For pull requests only** would block it. Leave administrators, teams and other Apps off the list.
4. Enable **Restrict creations**, **Restrict updates** and **Restrict deletions**, then select **Create**. [GitHub controls deletion separately](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets). This restriction can prevent automatic branch cleanup after a merge. Leave the branch in place for the next proposal.

If you use historical backfill, apply the same rules and App-only bypass to the exact branch `release/changelog-backfill` before running it.

### Verify protection without changing the branch

Reopen the saved ruleset in **Settings → Rules → Rulesets** and confirm the exact target, active enforcement and sole **Always allow** entry for the release App. Check the [effective rules for the branch](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch) from the consumer checkout, even before the branch exists.

```sh
gh api 'repos/{owner}/{repo}/rules/branches/release%2Fnext' --jq '.[].type'
```

Look for `creation`, `update` and `deletion`. Review any overlapping rules that could block direct App writes. For backfill, repeat with `release%2Fchangelog-backfill`. These checks require no test pushes or deletions.

## Repository release policy

Put release planning settings in `.rolling-release/config.json` on `main`. Set `startSha` to an exclusive starting commit and set `publishImage` to `false` for tag and GitHub Release publication only. Both fields are optional. An existing stable tag takes precedence over the starting commit. Explicit `start-sha` and `image-enabled` workflow inputs still override the file settings. Image publishing defaults to enabled.

The planner reads the file from the exact source commit that it reviews. Replay uses the baseline and image choice already captured in `.rolling-release/review.json`. GitHub Actions holds the App credentials and the operational write switch.

## Request a major release

Upgrade the caller to a revision supporting `targetMajor` before using this setting. Older revisions reject unknown configuration keys. To declare v1.0.0, merge a PR such as `chore(release): declare the stable API` that adds this field to `.rolling-release/config.json`, preserving any other settings.

```json
{
  "targetMajor": 1
}
```

This works from a 0.x tag or a reviewed starting commit. A nonempty batch can consist entirely of maintenance PRs. Review the generated version, notes and files, then merge the release PR when ready. Only use `!` for actual breaking changes.

The target must be a positive safe integer. From v1.4.2, set it to 2 for v2.0.0. Skipping major versions blocks planning. Once a stable tag reaches or exceeds the target, you can leave the field in place or remove it. Ordinary title-based bumps resume, including future breaking changes. Replay uses the configuration at the original reviewed source commit.

## Version files

By default, Rolling Release looks for each ecosystem at the repository root. To release projects in subdirectories, set `versionDirectories` in `.rolling-release/config.json`. Each entry replaces root discovery for that ecosystem. Omit an entry to keep its default.

```json
{
  "versionDirectories": {
    "node": "frontend",
    "python": "backend",
    "cargo": "services/native"
  }
}
```

This example requires `frontend/package.json`, `backend/pyproject.toml` and `services/native/Cargo.toml`. Use one repository-relative directory per ecosystem with forward slashes. Missing manifests, absolute paths, symlinks, empty segments and `.` or `..` segments block planning.

Point each entry at the project or workspace root. Rolling Release resolves supported lockfiles and workspace members from that directory and updates them to the shared release version. Proposal checks use the settings from the reviewed source commit. The changelog and review record stay at their usual repository paths.

| Project | Managed files                                                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm     | Root and shared `package.json` versions and first-party references, plus `package-lock.json` or `npm-shrinkwrap.json` mirrors                                                  |
| pnpm    | Shared packages selected by `pnpm-workspace.yaml` and their local importer entries in `pnpm-lock.yaml`                                                                         |
| Bun     | Shared package manifests and the text `bun.lock` format. Migrate older binary `bun.lockb` with Bun before adoption.                                                            |
| Python  | Static versions in `pyproject.toml`; local project entries in `uv.lock` or Poetry 2.1 lockfiles. Generated or backend-computed versions require a static version for adoption. |
| Rust    | Single crates and shared Cargo workspaces with inherited versions, local dependency requirements, and `Cargo.lock`                                                             |

In uv workspaces, members inherit dependency sources from the root and can override individual sources. The planner updates a pin when the effective source is unconditionally local. If a workspace source is conditional and the planner cannot establish that the pin is local in every case, it stops and names the dependency for review before rewriting the pin.

The writer expects participating packages to share the previous stable version. Ambiguous ownership or independently versioned packages require maintainer review. An image-only repository can release using the changelog and reviewed record alone.

The review record also retains the provider commit that generated it. Quality, promotion and publication select that producer from verified provider history for replay. If it is unavailable, restore access to the reviewed provider revision and rerun the original release event. Set `RELEASE_LOG_WRITE_ENABLED=false` to pause automatic writes while retaining manual preview.

## Require scoped pull request titles

On every pull request, including edits, call the validator at a reviewed commit. Give the caller read access to contents and pull requests. The job checks the current title against the event head, without checking out the proposed code. Use this caller and replace FULL_SHA with the provider commit.

```yaml
name: PR title
on:
  pull_request:
    types: [opened, reopened, synchronize, edited, ready_for_review]
permissions:
  contents: read
  pull-requests: read
jobs:
  title:
    uses: lhajoosten/rolling-release/.github/workflows/pr-title.yml@FULL_SHA
    with:
      app-id: ${{ vars.RELEASE_APP_ID }}
    secrets:
      app-private-key: ${{ secrets.ROLLING_RELEASE_PRIVATE_KEY }}
```

Require the observed `title / validate` GitHub Actions check on main. Require PRs, restrict bypasses, and use squash merges with the PR title as the default. Protect changes to workflow files. Checks attach to commits, so a title edit can race a merge. Verify the current title again before merging. Historical replay accepts older unscoped titles.

Use lowercase scopes such as `ci` or `azure-api` and a single-line subject. Use `chore(ci): update workflow pins` for routine maintenance. The types docs, build, chore, ci, refactor, style and test wait for a releasable change. Use feat for a minor change and fix, perf or revert for a patch. A breaking marker such as `feat(api)!: remove legacy routes` takes precedence. The first release defaults to 0.1.0. Reviewers still decide whether the classification fits the change.

### Automatic PR title correction

Correction defaults to enabled in the existing title check. Upgrade your pinned title caller and pass the two App settings shown above. The release App needs **Pull requests: Read and write**. The workflow token stays read-only. Protect the caller and limit repository write access to trusted contributors because same-repository workflows can use repository secrets.

The check reads `.rolling-release/config.json` from the PR base commit on `main`. To keep validation and disable edits, add this boolean to that file. Upgrade every provider pin that reads the file before adding the key. Older versions reject unknown settings.

```json
{
  "autoCorrectPrTitle": false
}
```

Omit the file or key, or set it to `true`, to enable correction. A PR cannot change its own policy. Callers without App credentials, forks and Dependabot receive validation only. The bot leaves valid titles and release or backfill proposals alone.

- `Fix(API)!: remove legacy endpoint` becomes `fix(api)!: remove legacy endpoint`. The subject and breaking marker are preserved.
- For `Handle missing headers`, the bot can supply `fix(api): ` if every commit has that scoped prefix and the branch type agrees. It considers up to 100 commits and declines incomplete or conflicting evidence.

If the check cannot determine the release impact or lacks permission, edit the PR title to `type(scope): subject` and let the check rerun. The bot checks the open PR, base, head and original title immediately before updating only the title. It verifies the result and leaves Git commits unchanged.

## Recover after a metadata-only history rewrite

Use this once when the last automated release is still intact but its landing is outside rewritten `main`. Pause writes with `RELEASE_LOG_WRITE_ENABLED=false`. Keep the App-only protections and the published proposal head on `release/next`. Do not change old tags, assets or attestations. Resolve any open proposal or incomplete publication before starting.

1. Verify the last merged App release PR, original landing SHA, immutable stable tag and published notes. Check the original artifacts and attestations. The rewritten tip must have the same Git tree as the original release landing.
2. Review and publish a newer immutable stable release on the rewritten history. Its landing must have exactly one parent with that matching tree. Review the release-only diff, versions, changelog and artifact provenance. Confirm the latest reachable stable tag points to that exact landing and the published GitHub Release is named after the tag.
3. In a reviewed maintenance PR, pin the upgraded provider and set a literal `history-recovery` under the release cycle job's `with`. Use `old-PR-number:original-landing-SHA:new-tag:new-landing-SHA` with full commit IDs. For example,

   ```yaml
   history-recovery: "142:3102909ca30deda0c2aa531d098b00148003be34:v0.9.1:08f623156851b64e92a8525f121faab1f9def33c"
   ```

4. Dispatch from protected `main` with `retry-pr` empty. Expect `kind: pending` with only post-boundary maintenance PRs (an empty list at the boundary). Repeat and verify the proposal ref and published outputs are unchanged. Stop on any mismatch. The provider rechecks both immutable releases, historical review evidence, tree continuity and proposal lineage. Artifact and attestation review remains a maintainer responsibility.
5. Enable writes only after a successful preview. Keep the pin through the next ordinary feature or fix. Check the single proposal includes only post-boundary PRs and bumps the new version. Review and merge it when ready to publish. Verify the new tag, notes and configured artifacts, then remove the pin in a maintenance PR before further changes. A stale pin blocks proposal planning. It never authorizes promotion, publication or a forced push.
