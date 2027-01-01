# Rolling Release

Rolling Release builds a version plan and changelog from verified Git history and merged pull requests. Use the stable release for existing automation and the V2 preview for isolated evaluation.

**V2 preview:** [v2.0.0-rc.6](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.0-rc.6) is available for isolated evaluation. See the [RC6 quickstart and vendor examples](docs/v2-prerelease.md). V1.3.3 remains stable.

![Rolling Release prepares a release PR with a changelog and tags the merged commit.](docs/assets/rolling-release-header.webp)

## Choose a version

| Version                                                                                         | Use                                                | Docker Hub tag                           |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------- |
| [v1.3.3](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v1.3.3)           | Stable release and current production CLI          | `lhajoosten/rolling-release:v1.3.3`      |
| [v2.0.0-rc.6](https://source.tanstack.com/@lhajoosten/rolling-release/releases/tag/v2.0.0-rc.6) | Prerelease for read-only plans and local proposals | `lhajoosten/rolling-release:v2.0.0-rc.6` |

For a reproducible V2 preview, use the image built at [the RC6 commit](https://source.tanstack.com/@lhajoosten/rolling-release/commit/7e46cca15f5bfe06e0b52e982c4e2f65de028e77).

```sh
image=lhajoosten/rolling-release@sha256:8a854c1ddf5c14e2428fdcbe94d31dfa79188c2dea9834814538740731567f23
docker pull "$image"
docker run --rm --network none --read-only "$image" --version
```

For offline replay, set `input` to a directory with a clean full clone in `repo/` and its reviewed `evidence.json`. Match the repository name to the evidence. The container runs as UID 1000. It needs read access and Git must trust the checkout ownership. No forge or registry credentials go into the container.

```sh
input="$PWD/input"
docker run --rm --network none --read-only --cap-drop ALL \
  --mount "type=bind,src=$input,dst=/input,readonly" "$image" \
  plan --root /input/repo --repository lhajoosten/rolling-release \
  --evidence /input/evidence.json --status-json
```

**Qualification.** The published RC6 image reproduced the verified proposal files and manifest for captured Source, GitHub and Azure Repos histories. A protected Source job and an Azure Build Service created bot-owned drafts; replay retained the same draft. The canary test merges and tags were completed with operator approval. The GitHub App opened [canary draft #4](https://github.com/lhajoosten/rr-v2-qualification/pull/4) and reused it on replay; independent approval and the test merge/tag remain pending. These exercises do not qualify unattended publishing, registry writes or rollback across all providers. Source tag protection allows changes by authorized administrators and jobs; Azure ref locks are reversible. Keep production release writes disabled.

The example uses Source. For a deleted squash head, also mount the [reviewed original-commit capture](docs/v2/vendor-planning.md#preserve-source-originals-before-a-squash) and set `ROLLING_RELEASE_SOURCE_CAPTURES` to its container path and verified digest. For GitHub, add `-e ROLLING_RELEASE_PROVIDER=github` before the image. Azure Repos requires `-e ROLLING_RELEASE_PROVIDER=ado` even for offline parsing of `--repository organization/project/repository`. Live Azure reads also require the project and repository IDs listed below.

**Stable V1.3.3 only.** The provider table describes the stable workflows. For RC6, use the protected preview and read-only examples below.

## Choose a provider

| Provider        | Proposal and authentication                                                                                                      | Publication                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| GitHub Actions  | The release GitHub App maintains the release PR. Configure the app credentials in Actions.                                       | GitHub tag and release, with optional image publication to GHCR.         |
| TanStack Source | In this repository, a protected CI job creates a draft with the native job identity. The branch and PR are checked before reuse. | Source tag and release, with separately verified Docker Hub publication. |

## Current commands

The V2 CLI exposes read-only inspection and explicitly gated write commands:

```sh
node src/cli.ts doctor --repository lhajoosten/rolling-release
node src/cli.ts doctor --repository lhajoosten/rolling-release --json
node src/cli.ts plan --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --json
node src/cli.ts plan --repository lhajoosten/rolling-release --live --json
node src/cli.ts migrate --dry-run --repository lhajoosten/rolling-release --mapping ./legacy-mappings.json --observation ./legacy-observation.json --json
node src/cli.ts migrate --dry-run --repository lhajoosten/rolling-release --start-sha <full-commit-oid> --json
node src/cli.ts migrate --dry-run --repository lhajoosten/rolling-release --consumers ./consumer-pins.json --json
node src/cli.ts propose --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --output ./proposal-output --json
node src/cli.ts propose --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --write --enable-writes --json
node src/cli.ts publish --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --input ./publication-input.json --enable-writes --json
node src/cli.ts image --repository lhajoosten/rolling-release --evidence ./plan-evidence.json --input ./image-input.json --enable-writes --json
```

`doctor` reports provider capabilities, `main` and `v*` policy, proposal-branch write scope, CI identity, source-pin reachability, release baseline, manifests, registry readiness and legacy review state. It exits `0` when the report is ready and `1` when it is blocked. It never writes to Git, the forge or a registry, and it never prints credential values.

`plan` computes a deterministic release plan from an exact local Git history and either a captured typed evidence file or a bounded live Source, GitHub or Azure Repos read (`--live`). It exits `0` for planned, pending and no-release results and `1` for blocked results. It never writes to Git, the forge or a registry. See [the release-plan contract](docs/v2/m1-release-plan.md) for the evidence schema and operational limits.

`migrate --dry-run` verifies legacy proposal state, exact historical mappings, an explicit baseline and historical changelog identities without writing. The `--consumers` mode evaluates captured pin/lock evidence only and reports `live: "not-performed"`. See [M8 historical adoption and migration](docs/v2/m8-historical-adoption.md) for evidence schemas, states and operational limits.

**Available in RC6.** A successful local `propose --json` includes `pullRequestBody` for draft creation. The description starts with a level-one version and date heading. Summary and What changed use level three, and grouped changes use level four. A horizontal rule separates summary from changes. The final line is the native tag comparison, for example `v1.2.3...v1.3.0`, after any truncation notice. The target tag resolves when the release is published; the first release has no comparison. The 4,000-character limit includes headings and links. Oversized notes retain complete PRs and one footer counting omitted PRs with a link to the complete `CHANGELOG.md` at the proposal commit. The full file, manifest digest and publication notes remain complete. The description is never evidence of approval. The changelog preserves its title and prior releases, inserts the new version beneath the title using `Release: vX.Y.Z - (YYYY-MM-DD)`, and ends the entry with **Full changelog** and a native comparison link. Optional AI-assisted highlights appear only in the draft description.

### Requirements for bot-created release PRs

Read-only planning and local proposal generation need no PR write access. For hosted drafts, use a repository-scoped CI identity and require approval from a different person on the current head. Protect the target branch, dismiss stale approvals and keep publication credentials out of the draft job.

- **Source** supports a [protected manual draft](docs/v2/source-draft.md) from a pre-staged commit. Grant read access and `pulls: create` only. An operator completed the reviewed test merge, tag and release.
- **GitHub** requires a repository-scoped identity able to read contents and write pull requests. Keep independent review mandatory. If Actions cannot create PRs, use a dedicated GitHub App restricted to this repository or keep the integration read-only. Do not enable self-approval.
- **Azure Repos** requires repository read access and **Contribute to pull requests** (`PullRequestContribute`) for the project Build Service. Limit the job token to the project and referenced repository. Require at least one reviewer, exclude the creator’s vote and reset votes on new commits. The draft job needs no push, force-push, policy bypass or administration rights.

RC6 generates proposal text for all three providers. Separate trusted Source, GitHub App and Azure draft writers were exercised on isolated canaries. Granting permissions alone does not enable production delivery. If a separate publisher is used, verify the approved commit and landed tree before creating a tag. Reuse an existing tag only when it already points to the exact landing. Stop on a mismatch. Readback and reversible locks do not guarantee immutability.

### Protected Source draft preview (RC6)

A separate [manual Source job](docs/v2/source-draft.md) can open one bot-owned draft from reviewed, pre-staged proposal inputs. It needs pull request creation and read access. The controller runs separately from the image and does not approve, merge, tag or publish. RC6 is a prerelease for isolated evaluation, not automatic production publication.

## Configure a read-only V2 preview

Use the V2 checkout with Node 26.15.1, pnpm 12.31.0 and Git. The examples below use the V2 CLI. Use a trusted full checkout of the actual repository with tags, original commits and matching origin. Live planning requires a local branch named `main`. Fetch missing originals from the trusted forge before planning. A shallow clone, detached branch, inconsistent history or missing capability should block the job.

A full main checkout alone can lack deleted squash heads. If the result is `MISSING_ORIGINAL_EVIDENCE`, inspect the private plan JSON for `details.commitSha`. Obtain that exact object from a trusted retained clone or a verified captured commit object in the evidence bundle. Check the full object identity before replay. A forge summary, title or patch is insufficient. If the original is unavailable, keep the result blocked.

For captured replay, keep the reviewed evidence outside the checkout. Match its repository, source commit, Git format and provider to the checkout. No token is needed.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
node dist/src/cli.js plan --root /input/repo --repository lhajoosten/rolling-release --evidence /input/evidence.json --status-json
```

For a live public Source preview from the consumer repository, point `RR_CLI` at the absolute path of the built `dist/src/cli.js`. This is a shell variable in this example. The CLI does not read it.

```sh
ROLLING_RELEASE_PROVIDER=source node "$RR_CLI" plan --repository lhajoosten/lint-gate --live --status-json
```

Use `--status-json` as the final argument for the redacted status. Exit 0 can mean planned, pending or no release. Exit 1 means blocked. Inspect the code before retrying with the same inputs. Full `--json` may contain private subjects and evidence. Keep it out of public logs.

### Workflow files

For the first three examples, copy [plan.sh](examples/integrations/plan.sh) to `examples/integrations/plan.sh` in the workflow repository. Run on a dedicated Linux runner with Bash, Git, Node and npm. The helper verifies the checkout SHA and fetches the public RC6 commit into scratch space. It installs only production dependencies from the frozen lock with scripts disabled and runs the TypeScript CLI. Verify the pinned revision before rollout. Allow outbound HTTPS to Source, npm and the selected forge API. The runner setup also needs access to its Node distribution. No example proposes, tags, pushes or publishes.

| File and destination                                                                                          | Required inputs and minimum access                                                                                                                                                                                                 | Qualification                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Source](examples/integrations/source.ts) to `.source/workflows/rolling-release-preview.ts`                   | Manual on protected main. Source supplies the checkout, repository and head. Allow checkout and tag reads. Public API reads use no secret.                                                                                         | Validate with `src ci plan --json`. The example grants no push or PR creation permission.                                                                                                                 |
| [GitHub Actions](examples/integrations/github-actions.yml) to `.github/workflows/rolling-release-preview.yml` | Run manually on main. Allow only contents and pull requests read access. The built-in job token is mapped only to the plan step.                                                                                                   | Native GitHub read path. No write jobs or personal access token required.                                                                                                                                 |
| [Azure Pipelines](examples/integrations/azure-pipelines.yml) as a manually selected pipeline file             | The agent needs read access to its workflow checkout and a public Source repository selected by `sourceRepository`. No Azure service connection or system token passed to the script.                                              | Azure runs the preview. The example clones public Source main. For native Azure Repos reads, use the [Azure Repos example](docs/v2/vendor-planning.md#azure-repos).                                       |
| [Kubernetes Job](examples/integrations/kubernetes-job.yml) as a local manifest                                | Uses the RC6 digest above. Mount a prepared read-only PVC at `/input` containing the full `repo/` including .git and reviewed `evidence.json`. Match the repository argument. UID 1000 must own the checkout and have read access. | Offline replay. The workload needs no service account token, registry push rights or forge network access. Configure a pull-only image secret externally if required. No cluster was used for validation. |

The workflow helper requires `RR_EXPECTED_SHA` from the trusted checkout and the matching provider repository variable. These workflows set them automatically. Use a protected workflow definition and trusted code only. Never pass secrets to fork or untrusted PR jobs. These read-only workflow examples have not been independently requalified after the RC6 pin update. Production provider writes remain unqualified.

### Environment and minimum permissions

See [native planning and reviewed Source captures](docs/v2/vendor-planning.md) for the RC6 commands, permissions, limits and container checks. The Azure Pipelines workflow example uses a Source checkout. The Azure Repos adapter has its own read-only example in the guide.

| Azure Repos and Source input                                              | Purpose                                                                                                      |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `ROLLING_RELEASE_AZURE_PROJECT_ID`, `ROLLING_RELEASE_AZURE_REPOSITORY_ID` | Required GUIDs for live Azure planning. Use protected settings.                                              |
| `SYSTEM_ACCESSTOKEN`                                                      | Azure Pipelines job secret for private Azure Repos reads only.                                               |
| `ROLLING_RELEASE_SOURCE_CAPTURES`                                         | Optional reviewed JSON list of absolute receipt paths and trusted SHA-256 digests. Keep commit data private. |

| Input                                        | When required                                                                                                                                                                                                      | Scope                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ROLLING_RELEASE_PROVIDER`                   | Optional `source`, `github` or `ado` for planning. Default Source unless `GITHUB_ACTIONS=true` and `GITHUB_REPOSITORY` is set.                                                                                     | Select the matching provider for live reads and repository parsing. Captured evidence retains its provider.                                                  |
| `--repository`, `ROLLING_RELEASE_REPOSITORY` | Supply one exact `owner/name` identity or `organization/project/repository` for Azure Repos. The flag wins, then the environment override, then provider defaults.                                                 | Source falls back to `TSS_REPO` then `ROLLING_RELEASE_SOURCE_REPOSITORY`. GitHub falls back only to `GITHUB_REPOSITORY`.                                     |
| `TSS_READ_TOKEN`                             | Optional Source live plan secret for authorized non-public reads.                                                                                                                                                  | Read only repository metadata, PRs, commits and releases. The planner never falls back to `TSS_TOKEN`.                                                       |
| `TSS_TOKEN`                                  | Source doctor and migration reads when authentication is necessary.                                                                                                                                                | Use a read-only identity. Inspect policy and ref metadata only when needed. Token presence does not prove a protected invocation or write scope.             |
| `GITHUB_TOKEN`, fallback `GH_TOKEN`          | Optional GitHub GET authentication for doctor, plan or migration.                                                                                                                                                  | Read repository metadata, contents, PRs and releases. A missing policy read must remain unverified.                                                          |
| `TSS_FORGE_URL`, `GITHUB_API_URL`            | Optional trusted API root overrides.                                                                                                                                                                               | Keep provider defaults unless using a verified host. Never route a token to an endpoint supplied by a PR.                                                    |
| `ROLLING_RELEASE_REGISTRY_REPOSITORY`        | Optional HTTPS destination such as `https://registry.example.org/team/tool` with `publishImage: true`. Legacy fallback is `ROLLING_RELEASE_SOURCE_OCI_REPOSITORY`.                                                 | No registry secret or permission is needed by `doctor`. It validates the destination locally and reports `unverified` without contacting the registry.       |
| `ROLLING_RELEASE_REGISTRY_AUTHORIZATION`     | Only a caller explicitly invoking the registry adapter in authenticated mode passes a complete authorization header as a secret. Pair the legacy destination only with `ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION`. | Registry read only. An authenticated `GET /v2/` cannot prove push permission or image identity. Never provide registry credentials to the example workflows. |

Source identity diagnostics consume runner evidence from `TSS_REPO`, `TANSTACK_SOURCE_REPOSITORY`, `TANSTACK_SOURCE_JOB_ID`, `TANSTACK_SOURCE_SHA`, `TANSTACK_SOURCE_REF` and `TANSTACK_SOURCE_EVENT`. The actor comes from `TSS_ACTOR`, `TANSTACK_SOURCE_ACTOR` or `ROLLING_RELEASE_SOURCE_CONTEXT_ACTOR`. A trusted wrapper supplies `ROLLING_RELEASE_SOURCE_CONTEXT_REF`, `ROLLING_RELEASE_SOURCE_CONTEXT_TRUST` and `ROLLING_RELEASE_SOURCE_CONTEXT_PROTECTED_INVOCATION`. Never synthesize these values to make doctor pass. No environment variable qualifies a writer.

[Optional AI normalization](docs/v2/optional-normalization.md) defaults off. There is no CLI model switch or built-in API key variable. An independently authorized caller supplies the TanStack AI adapter, provider identifier, verified model list and request budget. The preferred model identifier is `gpt-6-luna` only if available. Keep provider inference credentials in that caller's secret manager. Hosted use requires independently authorized BYOK. Never forward a personal Codex session or subscription. Ordinary planning and frozen replay need no AI credential.

Draft descriptions use a short deterministic summary by default. A trusted host can opt into [reviewed AI-assisted highlights](docs/v2/optional-normalization.md#optional-draft-highlights). The proposal retains the approved selection for replay.

## Preserved deterministic behavior

The pure V1.3.3 release core remains under `src/domain/`:

| Verified commit subject                           | Effect from `v1.2.3`                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------- |
| `feat(export): add CSV export`                    | Minor → `v1.3.0`                                                        |
| `fix(export): retain export settings`             | Patch → `v1.2.4`. Performance improvements and reverts also bump patch. |
| `feat(api)!: remove the old endpoint`             | Major → `v2.0.0`. A breaking change before 1.0 bumps minor.             |
| `docs: explain exports` or `chore: update checks` | Waits for the next releasable batch.                                    |

The highest bump in a batch wins. Release membership is derived from Git history rather than forge response or merge order. The planner uses verified original commit subjects. PR titles and bodies cannot supply release notes.

## Architecture and evidence

- `src/domain/` contains pure release, version, configuration, doctor and migration evaluation logic.
- `src/ports/` contains read-only capability contracts.
- `src/application/` orchestrates doctor and migration use cases without importing adapters or CLI code.
- `src/adapters/` contains Git, Source, GitHub, shared HTTP, registry, image, workspace, CI and clock boundaries.
- `src/cli/` parses arguments, composes injected ports and formats output.
- `pnpm check:architecture` enforces the boundary rules with dependency-cruiser.

RR-001 evidence is recorded in [the V1.3.3 baseline](docs/v2/baseline-evidence.md), [the whole-codebase inventory](docs/v2/v1-inventory.md) and `tests/fixtures/captured/`. The captures cover the required Source PRs, policies, consumer pins and public GitHub flows while explicitly recording unverified private, hosted SHA-256 and OCI claims. RR-004–RR-008 are documented in [the M1 release-plan contract](docs/v2/m1-release-plan.md); M7 provider parity and its qualification limits are documented in [M7 GitHub parity](docs/v2/m7-github-parity.md); [M8 historical adoption and migration](docs/v2/m8-historical-adoption.md) records legacy evidence, consumer qualification and remaining operational gaps.

Historical V1 guides remain under `docs/` for reference. They describe the published V1.3.3 lifecycle, not commands available on this V2 branch.

## Development

Use Node 26 and pnpm 12.31.0:

```sh
pnpm install --frozen-lockfile
pnpm verify
```

`pnpm verify` runs formatting, type-aware lint, strict TypeScript, architecture checks, the test suite with coverage, CLI compilation and the documentation build. See [CONTRIBUTING.md](CONTRIBUTING.md) for focused tests and contribution rules.

[Source self-release transition and remaining gates](docs/v2/source-transition.md)
