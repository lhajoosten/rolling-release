# Rolling Release

For maintainers shipping from a protected branch, Rolling Release turns merged pull requests into one reviewable release. It checks the original commits against Git, selects a version, updates the changelog and validates the package files before anyone publishes a tag.

![Rolling Release prepares a release PR with a changelog and tags the merged commit.](docs/assets/rolling-release-header.webp)

[Quickstart](#quickstart) · [Configuration](#configuration) · [Source](#tanstack-source) · [GitHub](#github-actions) · [Azure DevOps](#azure-devops) · [Migrating from V1](#migrating-from-v1)

**V2.0.1 is stable.** If you use V1, compare your release history and version files with a read-only V2 plan before switching your workflows.

## How a release works

1. **Merge a change.** Give the original commits Conventional Commit subjects. Keep the PR and its original Git objects available for verification.
2. **Plan on protected main.** Rolling Release finds the latest reachable stable release, checks each landing against its native PR and computes the next version. A manual preview stops here.
3. **Review the release PR.** A trusted controller stages the generated tree. The provider identity opens a draft with the proposed version, changelog and validation record. A maintainer checks the diff and required CI before merging.
4. **Publish the exact landing.** A protected job checks the bot identity, reviewed head, base, tree and resulting merge commit. The release tag points to that landing. Image publication requires a separately authorized registry writer.

The CLI handles planning and local proposal generation for Source, GitHub and Azure Repos. Hosted writes need a provider-specific controller. Copying a preview workflow does not install an App or grant publication privileges.

For Rolling Release itself, the protected Source job publishes the tag and release. The [delivery controller](docs/source-self-consumer.md#docker-hub) watches for the approved version, verifies the receipt, builds the tagged Linux image and mirrors the same landing and release notes to GitHub. Its trusted host must stay online until both destinations are verified.

## Quickstart

Use [v2.0.1 on Source](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.1) or the [GitHub release](https://github.com/lhajoosten/rolling-release/releases/tag/v2.0.1). Docker Hub publishes the Linux AMD64 image `lhajoosten/rolling-release:v2.0.1`. Pin the verified digest for reproducible runs.

```sh
image=lhajoosten/rolling-release@sha256:9442e36197e66a6318aabcbc2f74b476a9f85359a6bace4108bddef4d39b148b
docker pull "$image"
docker run --rm --network none --read-only --cap-drop ALL "$image" --version
```

For the CLI, use Git, Node.js 26.13 or newer within Node 26, and pnpm 12.31.0. Build the pinned source outside the repository you plan to release.

```sh
tool=$(mktemp -d)
git clone --branch v2.0.1 --single-branch https://source.tanstack.com/@lhajoosten/rolling-release.git "$tool"
test "$(git -C "$tool" rev-parse HEAD)" = "a1b90a489b3e2e05c54e609269fa5a69ebaa3dc6"
(cd "$tool" && pnpm install --ignore-scripts --frozen-lockfile && pnpm build)
export RR_CLI="$tool/dist/src/cli.js"
node "$RR_CLI" --version
```

From a clean, full checkout of your own repository on `main`, select the matching provider and repository identity. This public Source example reads the current live history.

```sh
git fetch --tags origin
export ROLLING_RELEASE_PROVIDER=source
repo=lhajoosten/rolling-release
node "$RR_CLI" plan --repository "$repo" --live --json
```

For a private repository, supply a narrowly scoped read token only to the planning step. Use `--status-json` as the last argument for a compact CI result. A `planned` result contains a version. `pending` means the changes do not yet call for a release. A `blocked` result identifies evidence or configuration that must be resolved.

### Generate a local proposal

Start with [captured release evidence](docs/v2/m1-release-plan.md) for the exact checkout. The JSON emitted by `plan` is a result. It cannot replace the input evidence.

```sh
evidence="$HOME/release-inputs/evidence.json"
out=$(mktemp -d)
node "$RR_CLI" propose --root "$PWD" --repository "$repo" \
  --evidence "$evidence" --output "$out/proposal" --json > "$out/manifest.json"
```

The output directory must be new. Inspect the changed files, `.rolling-release/review.json`, the manifest and `pullRequestBody`. Native package validation runs in isolation. Prepare matching tooling and cached metadata for offline checks. A missing dependency or divergent package version blocks the proposal.

For deleted Source squash heads, supply the [verified capture](docs/v2/vendor-planning.md#preserve-source-originals-before-a-squash) via `ROLLING_RELEASE_SOURCE_CAPTURES`. For a fully offline plan, mount a directory containing `repo/` and `evidence.json`. The container runs as UID 1000 and needs read access and trusted Git ownership.

```sh
docker run --rm --network none --read-only --cap-drop ALL \
  --mount "type=bind,src=$PWD/input,dst=/input,readonly" "$image" \
  plan --root /input/repo --repository "$repo" --evidence /input/evidence.json --status-json
```

### Offline Cargo proposals on main

This option requires a build containing the Cargo cache fix. The v2.0.0 tag predates it. Without an explicit seed, each validation starts with an empty Cargo home.

In a trusted preparation job, run `cargo fetch --locked` with a fresh Cargo home against the reviewed lockfile. Use the same Cargo version for validation. For the crates.io sparse layout below, record the digest once in protected configuration alongside the lockfile revision.

```sh
(
  cd "$CARGO_HOME/registry" || exit 1
  set -eo pipefail
  export LC_ALL=C
  registry=index.crates.io-1949cf8c6b5b557f
  find "cache/$registry" "index/$registry/.cache" -type f -print0 |
    sort -z | xargs -0 sha256sum | sha256sum
)
```

Mount the approved snapshot read-only outside the checkout. Set `ROLLING_RELEASE_CARGO_REGISTRY` to its absolute registry directory and `ROLLING_RELEASE_CARGO_SHA256` to the approved 64-character hex digest in both proposal generation and replay. Never derive the expected digest from the restored cache at validation time.

The validator copies only sparse index records and crate archives into a disposable home, checks the digest before invoking Cargo and keeps `cargo metadata --locked --offline`. Project Cargo configuration and links in the selected cache trees are rejected. Custom registries and Git dependencies are outside this seed format.

## Configuration

Commit `.rolling-release/config.json` alongside the code it governs. For example, this config requests the move from 1.x to 2.0.0 and records the intent to publish an image.

```json
{
  "targetMajor": 2,
  "publishImage": true
}
```

| Input                                    | Effect                                                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `fix:`, `perf:`, `revert:`               | Patch release                                                                                                                           |
| `feat:`                                  | Minor release                                                                                                                           |
| `feat(api)!: remove the legacy endpoint` | Breaking change. From stable 1.x, the next version is 2.0.0                                                                             |
| `docs:` or `chore(deps):` alone          | No bump on an established stable line                                                                                                   |
| `targetMajor`                            | Request the next major. A target already reached has no further effect. Skipping major versions is rejected                             |
| `startSha`                               | Full Git object ID to establish the starting point when adopting a repository without a stable baseline                                 |
| `versionDirectories`                     | Select repository-relative version directories by ecosystem, for example `{"node":"packages/cli","python":"sdk","cargo":"crates/core"}` |
| `publishImage`                           | Include image intent in the review. Registry credentials and the publication job are separate                                           |

The largest impact wins. Prerelease tags do not replace the stable baseline. For a squash, put `!` on the original breaking commit and preserve it in the PR title and squash subject. The planner reads the original subjects. A rewritten PR title alone cannot establish the change history. Preserve [Source originals](docs/v2/vendor-planning.md#preserve-source-originals-before-a-squash) before deleting a branch.

## CI and identities

Start with a manual, read-only preview. Run on the exact protected revision with full history and tags. Keep provider credentials out of untrusted PR jobs. The examples below assume a disposable Linux worker with Git and Node 26. The installed CLI path refers to the pinned build above. The helper bundled in the v2.0.1 tag still selects v2.0.0. The copy commands below pin it to the stable commit.

### TanStack Source

For a local preview, run the quickstart from your Source checkout with `TSS_READ_TOKEN` only where needed. For the manual [protected Source example](examples/integrations/source.ts), copy the workflow and its helper into your repository from the pinned source.

```sh
mkdir -p .source/workflows examples/integrations
cp "$tool/examples/integrations/source.ts" .source/workflows/rolling-release-preview.ts
sed 's/^revision=.*/revision=a1b90a489b3e2e05c54e609269fa5a69ebaa3dc6/' "$tool/examples/integrations/plan.sh" > examples/integrations/plan.sh
```

In **this repository**, a [protected push workflow](.source/workflows/rolling-release.ts) generates the proposal. The [separate App worker](scripts/source-app-draft.ts) checks the successful push run, regenerates the same head and digest, and opens the draft as `rolling-release[app]`. The worker runs outside CI with the installed App credential. A successful plan alone does not start the worker. Grant contents read/write and pull request read/create for staging. For draft updates, the tested installation also had issue read, create, comment and triage permissions. Check the worker’s exact grant list against the installation before running it. Keep App credentials out of PR jobs. The native publication job uses the protected job token and tag permission. The standalone [manual Source draft example](docs/v2/source-draft.md) instead uses `tanstack-source` and a pre-staged branch.

Source may classify an installed App’s PR as untrusted even after a maintainer authorizes CI. Check that every required job can obtain its pinned inputs at that trust level before enabling unattended proposals.

### GitHub Actions

The [manual preview](examples/integrations/github-actions.yml) uses `workflow_dispatch` on `main` with `contents: read` and `pull-requests: read`. It passes the job token only to the plan step and checks out without persisting credentials.

```sh
mkdir -p .github/workflows examples/integrations
cp "$tool/examples/integrations/github-actions.yml" .github/workflows/rolling-release-preview.yml
sed 's/^revision=.*/revision=a1b90a489b3e2e05c54e609269fa5a69ebaa3dc6/' "$tool/examples/integrations/plan.sh" > examples/integrations/plan.sh
```

For a hosted proposal, install the GitHub App on the intended repository. Keep its private key in a protected secret and mint a short-lived installation token. The writer needs contents write for the proposal branch and pull requests write for the draft. Keep tag and release authority on the protected publisher. The qualification used `rolling-release-log[bot]`. Verify the actual actor, head and raw squash subject, including the PR number.

### Azure DevOps

For native Azure Repos, use a manually queued pipeline on `main`. Set `RR_CLI` to the absolute installed CLI path on the agent and replace the three repository slugs. Map the job token only to the trusted step.

```yaml
trigger: none
pr: none
steps:
  - checkout: self
    fetchDepth: 0
    fetchTags: true
    persistCredentials: false
  - bash: |
      set -euo pipefail
      test "$BUILD_SOURCEBRANCH" = refs/heads/main
      test "$(git rev-parse HEAD)" = "$BUILD_SOURCEVERSION"
      git switch -c main "$BUILD_SOURCEVERSION" || git switch main
      test "$(git rev-parse HEAD)" = "$BUILD_SOURCEVERSION"
      node "$RR_CLI" plan --repository example-org/example-project/example-repo --live --status-json
    env:
      RR_CLI: $(RR_CLI)
      ROLLING_RELEASE_PROVIDER: ado
      ROLLING_RELEASE_AZURE_PROJECT_ID: $(System.TeamProjectId)
      ROLLING_RELEASE_AZURE_REPOSITORY_ID: $(Build.Repository.ID)
      SYSTEM_ACCESSTOKEN: $(System.AccessToken)
```

Grant the project Build Service project visibility and repository Read. A separate proposal writer needs scoped branch creation and contribution plus **Contribute to pull requests**. A publisher needs tag creation and access to the designated Azure Artifacts feed. The [Azure adapter](docs/v2/ado-artifacts-publication.md) stores a versioned Universal Package receipt. The [Azure Pipelines example](examples/integrations/azure-pipelines.yml) demonstrates a different setup, where Azure runs the job against a public Source repository.

## Review, publication and replay

- Compare the proposed version, source SHA, generated tree and validation results before marking a draft ready. Wait for required scans and resolve current-head change requests.
- Dependency updates appear under their original commit subjects. The draft shows a summary, grouped changes and a comparison link. The 4,000-character limit keeps whole changelog bullets in order and counts each partly or fully omitted PR once. A shortened draft links to the complete `CHANGELOG.md` on the proposal head.
- A release publishes notes in the provider body. Only distribution files belong in downloads. Keep the review in Git and the receipt with CI or the provider.
- Before replay, verify the original landing, tag target, release and recorded evidence. Reuse exact matches. Stop on missing authority or conflicting records. Never move an existing release tag to repair a mismatch.
- In this repository, a protected manual `retryLanding` request must identify the release commit at the tip of `main` or its immediate parent after a publisher-only repair. Registry publication and verification are separate operations.

**Native evidence.** Follow the [Source migration](https://source.tanstack.com/@lhajoosten/rolling-release/pull/306), [protected proposal run](https://source.tanstack.com/@lhajoosten/rolling-release/ci/3f33a547-b2f2-d91a-5491-938dd6a86ff0) and [App draft](https://source.tanstack.com/@lhajoosten/rolling-release/pull/342). Earlier isolated qualification runs covered Source, GitHub and Azure Repos. The [GitHub canary PR](https://github.com/lhajoosten/rr-qualification-cae28736/pull/2), [release](https://github.com/lhajoosten/rr-qualification-cae28736/releases/tag/v0.2.2) and [replay](https://github.com/lhajoosten/rolling-release/actions/runs/53196067373/attempts/2) show those earlier revisions. The Source and Azure canaries are private.

## Migrating from V1

Keep existing [V1.3.3 callers](https://source.tanstack.com/@lhajoosten/rolling-release/blob/v1.3.3/README.md) pinned until you have compared their release history and version files with a V2 preview. Use `migrate --dry-run` for [historical adoption](docs/v2/m8-historical-adoption.md). Review the first local proposal and verify provider permissions before enabling a hosted writer. The V1 workflow entry points and V2 CLI are different interfaces.

## Development and reference

```sh
pnpm install --frozen-lockfile
pnpm verify
```

[Provider evidence](docs/v2/vendor-planning.md) · [Version files](docs/v2/m2-proposal-tree.md) · [Proposal lifecycle](docs/v2/m4-proposal-lifecycle.md) · [Publication](docs/v2/m5-publication.md) · [Optional normalization](docs/v2/optional-normalization.md) · [Kubernetes example](examples/integrations/kubernetes-job.yml) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE.md)
