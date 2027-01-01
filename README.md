# Rolling Release

Rolling Release turns merged pull requests into one reviewable proposal for the next stable version. It reads Git history, derives the version from PR titles, and updates the changelog, manifests and lockfiles together. **A maintainer approves publication by merging the release proposal.**

**V2 preview:** [v2.0.0-rc.7](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.0-rc.7) is available for isolated evaluation. See the [RC7 quickstart and vendor examples](docs/v2-prerelease.md). V1.3.3 remains stable.

![Rolling Release prepares a release PR with a changelog and tags the merged commit.](docs/assets/rolling-release-header.webp)

[Publish a container](docs/source-self-consumer.md#docker-hub) | [Docker Hub versions](https://hub.docker.com/r/lhajoosten/rolling-release/tags) | [Source releases](https://source.tanstack.com/@lhajoosten/rolling-release/releases)

For Linux amd64, choose a published version from Docker Hub and match it to the Source release.

```sh
docker pull lhajoosten/rolling-release:v1.3.3
```

[Architecture diagram](docs/architecture-diagram.md).

## How it works

1. Merge changes into `main`. The planner verifies each landing since the last stable tag against its pull request. Ambiguous history stops the plan.
2. Review the proposed version and generated files on `release/next`. A draft needs a maintainer to mark it ready before merging. Existing changelog entries retain their original bytes.
3. Merge the proposal when ready to ship. The protected publisher verifies the reviewed files, tags the exact landing and publishes the reviewed notes. Recovery checks existing outputs before writing anything.

## Choose a provider

| Provider        | Proposal and authentication                                                                                                      | Publication                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| GitHub Actions  | The release GitHub App maintains the release PR. Configure the app credentials in Actions.                                       | GitHub tag and release, with optional image publication to GHCR.         |
| TanStack Source | In this repository, a protected CI job creates a draft with the native job identity. The branch and PR are checked before reuse. | Source tag and release, with separately verified Docker Hub publication. |

### GitHub Actions

Follow the [consumer setup](docs/consumer-setup.md) and [protect the release branch](docs/consumer-setup.md#protect-the-release-branch) so only the installed release app can manage it. Use the manual release cycle for a read-only preview. See [workflow operations](docs/release-workflow.md) for permissions and retries.

### TanStack Source

The [native workflow](.source/workflows/rolling-release.ts) uses protected `main`, a restricted push to `release/next` and draft creation. Its publication job requires separate protection for stable tags. No app key or personal machine is needed. The [Source guide](docs/source-self-consumer.md) covers setup, exact landing checks and recovery. The [private pilot](docs/source-pilot.md) uses separate credentials.

Lint Gate and Upkeep use the shared Source workflow. Pin the workflow import and runtime checkout to the same commit. This Lint Gate example uses [v1.3.3](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v1.3.3).

```ts
import { rollingRelease } from "src:lhajoosten/rolling-release@708f7d540a9614c2ec0f301c0422f4cb074b310d/.source/rolling-release.ts";

export default rollingRelease({
  project: "lint-gate",
  revision: "708f7d540a9614c2ec0f301c0422f4cb074b310d",
});
```

Run `src ci update` to regenerate the lockfile. See the [Source guide](docs/source-self-consumer.md#shared-source-workflow) for branch protection and verification.

To preview this repository from a complete, up-to-date `main` checkout with tags, install the locked dependencies with pnpm 12.31.0 and run the following with Node 26.

```sh
ROLLING_RELEASE_SOURCE_MODE=self-consumer \
ROLLING_RELEASE_SOURCE_REPOSITORY=lhajoosten/rolling-release \
ROLLING_RELEASE_PRODUCER_SHA="$(git rev-parse HEAD)" \
node src/cli.ts source-preview
```

## How titles determine the version

| Merged PR title                                   | Effect from `v1.2.3`                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `feat(export): add CSV export`                    | Minor → `v1.3.0`                                                        |
| `fix: retain export settings`                     | Patch → `v1.2.4`. Performance improvements and reverts also bump patch. |
| `feat(api)!: remove the old endpoint`             | Major → `v2.0.0`. A breaking change before 1.0 bumps minor.             |
| `docs: explain exports` or `chore: update checks` | Waits for the next releasable batch.                                    |

The highest bump in a batch wins. The title description supplies the changelog text, with a link to the PR and credit for its author when available. A single optional `Required action: ...` line in the PR description supplies a migration instruction. The renderer groups entries under ✨ Features, 🐛 Fixes, 📚 Documentation, 🛠️ Required actions and 🔧 Internal maintenance, omits empty sections, and ends each release after the first with a linked `Full changelog v1.2.3...v1.3.0`.

To declare the first stable API, set `"targetMajor": 1` in [the repository release policy](docs/consumer-setup.md#request-a-major-release). This proposes v1.0.0 even for a maintenance-only PR. The release PR still needs approval. Once the target is reached, normal title-based bumps resume.

The [PR title check](docs/consumer-setup.md#automatic-pr-title-correction) can correct unambiguous titles before merge using the release App. Correction defaults to enabled. Set `autoCorrectPrTitle` to `false` in `.rolling-release/config.json` to keep validation only.

## What the bot updates

The release PR synchronizes supported npm, pnpm and Bun manifests and lockfiles, static Python projects using Poetry or uv, and Cargo packages and workspaces. Shared-version workspace members move together. The [consumer guide](docs/consumer-setup.md) covers setup, supported file formats and the reviewed starting commit for a first release.

The current release PR stores its captured inputs in `.rolling-release/review.json`. This small record binds the reviewed titles, credits, required actions and generated file digests to their source commit. The bot can verify the landing and reproduce the notes even after someone edits a PR. The older `.release-log/inputs.json` is only relevant when identifying historical releases created by earlier versions of the bot.

## GitHub preview and historical backfill

Manually dispatch the release cycle to preview the next proposal without writing to GitHub. To replace an old or missing changelog, run the separate manual `changelog-backfill.yaml` workflow. It walks historical stable tags and their PRs, renders the same format, and opens a changelog-only review PR. It uses the available historical PR metadata and reports incomplete evidence.

See the [release contract and example changelog](docs/spec/186-release-cycle.md), [workflow operations](docs/release-workflow.md), and [container publication details](docs/container-release.md).
