# Read-only release planning after RC1

Use a full, clean clone with all tags and a checked-out local `main` at the expected protected revision. Keep the reviewed tool and its dependencies outside the consumer checkout. These commands describe the parity candidate. The published RC1 image predates these changes.

## Azure Repos

Set `RR_CLI` to the absolute installed `release-log` executable. Use the exact Azure DevOps organization, project and repository slugs. Bind independent project and repository GUIDs from trusted settings. The adapter accepts HTTPS Azure DevOps Services origins and SSH v3 origins, exact case, Git SHA-1 and simple ASCII slugs. A project name cannot replace a GUID.

```sh
export ROLLING_RELEASE_PROVIDER=ado
export ROLLING_RELEASE_AZURE_PROJECT_ID="$SYSTEM_TEAMPROJECTID"
export ROLLING_RELEASE_AZURE_REPOSITORY_ID="$BUILD_REPOSITORY_ID"
"$RR_CLI" plan --repository "example-org/example-project/example-repo" --live --status-json
```

Map the built-in Azure Pipelines job token to `SYSTEM_ACCESSTOKEN` on the trusted read step only. Grant the project-scoped identity repository Read and project visibility. Keep checkout credential persistence off. No contributor, project administrator, release manager, service connection or Azure subscription permission is needed. Never print the token. The client sends a Bearer header only to `https://dev.azure.com` and refuses redirects.

The Azure Repos adapter reads REST API 7.1 repository identity, main and tag refs, completed PRs, the PR commit list and individual Git commits. It checks the observed main and tags again at completion. It uses Git tags as baselines and never synthesizes a vendor release. A complete same-repository squash or no-fast-forward merge must match the native source, target, parent order and Git tree. Unsupported commit pagination (100 or more originals), a partial response, a fork, a rebase or a changed snapshot stops planning. The author reference is the native identity GUID. Captured planning and local proposal generation use provider `ado` with the same three-part repository identity. Doctor, migration, hosted proposal, release and image writes remain unavailable on Azure.

See [Git repositories](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/repositories/get?view=azure-devops-rest-7.1), [pull requests](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-request?view=azure-devops-rest-7.1), [commits](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/commits/get?view=azure-devops-rest-7.1) and [refs](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/refs/list?view=azure-devops-rest-7.1).

## GitHub

Use `ROLLING_RELEASE_PROVIDER=github` and an exact `owner/repo` on github.com. Grant only metadata, contents and pull request reads. The planner checks main and stable tag object identities before and after collection. A release with a branch in `target_commitish` requires an independent [tag ref](https://docs.github.com/en/rest/git/refs) and, for annotated tags, one verified tag object. A branch name never serves as a commit. Missing merge policy alone does not decide membership. A one-parent landing must collapse the full original graph onto its base with the exact head tree. A single rewritten commit can have the same topology as a squash. The planner classifies the footprint without asserting which UI button was clicked. Explicit rebase-only policy or contradictory parents, commits or trees block.

## Preserve Source originals before a squash

Use a separate, trusted job on an open same-repository PR. Pin the executable independently. Never run candidate scripts, install candidate dependencies or use a privileged PR event. Read the number, base and head from the trusted review event and check out that exact head with complete history. Supply only a read-only `TSS_READ_TOKEN` for private repositories. Keep the receipt outside the checkout with restricted access. It contains raw commit objects with author details and commit messages.

```sh
set -eu
umask 077
export ROLLING_RELEASE_PROVIDER=source
receipt=$(mktemp)
"$RR_CLI" capture-source "$TSS_REPO" "$PR_NUMBER" "$BASE_OID" "$HEAD_OID" >"$receipt"
sha256sum "$receipt"
```

The command checks the native pull twice, compares the complete native commit set to local Git, reads the original bytes and verifies each object ID, tree, parent list, subject and Git author. It emits a timestamped receipt to stdout only. Keep the **exact** file and independently review its SHA-256 in a protected record bound to the PR and head. Use one immutable receipt per revision. A new capture has a new observation time. Retain its reviewed predecessor for audit. No storage service is provisioned by the CLI.

After the merge, mount reviewed receipts read-only outside the checkout. Use the digest from the independent approval, never a digest calculated from untrusted input at replay time. Supply only receipts for the relevant proposals in this release range.

```sh
export ROLLING_RELEASE_SOURCE_CAPTURES='[{"path":"/review/pr-41.json","sha256":"REPLACE_WITH_REVIEWED_64_LOWERCASE_HEX"}]'
"$RR_CLI" plan --repository "$TSS_REPO" --live --status-json
```

The same setting works with captured plan evidence and local proposal generation. The receipt can only corroborate a native pull already in the evidence. It cannot add a pull, infer a missing mapping or invent a landing. An unmatched, changed or duplicated receipt blocks. The planner independently hashes the enclosed Git objects again. If a branch was deleted before capture and no verified retained originals exist, the release stays blocked.

## Offline container qualification

The Linux amd64 candidate installs pinned npm, pnpm, Bun, uv, Poetry, Python, Cargo and Rust. The signed Alpine package inventory and license expressions are in `container/validators.apks`. See `container/NOTICES` for sources and linked component details. Test unprivileged with a read-only input, an empty output parent owned by UID 1000, tmpfs for scratch and networking disabled. There are no host validator mounts. Validators still need dependency data for real dependency graphs. Missing offline packages must fail validation. Do not pass service credentials or bind a user home into the validation container.

Use the immutable locally built image ID or a separately verified registry digest. Check `--version` and run a real `propose --output` twice on the synthetic fixture, comparing manifest, reviewed files and native Git tree. Confirm that reusing an existing output blocks. A passing local build does not authorize a new release or a hosted writer.
