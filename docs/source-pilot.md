# TanStack Source preview and pilot

[Issue 247](https://source.tanstack.com/@lhajoosten/rolling-release/issues/247) covers the migration. Source can preview releases and inspect a landed proposal. Production Source writes remain disabled. The write rehearsal is restricted to the approved private pilot. The corresponding architecture decision in `docs/adr/0006-source-release-cycle.md` records the verified API surface and the rollout gates.

## Preview with an installation

Use a complete local Source clone with canonical HTTPS `origin`, all stable tags, and the current Source `main` commit checked out. Make the commits for the recorded PR heads available locally. Configure `startSha` in `.rolling-release/config.json` for a first release without a stable tag.

| Setting                               | Value                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `ROLLING_RELEASE_SOURCE_REPOSITORY`   | Exact Source repository, for example `acme/widget`                             |
| `ROLLING_RELEASE_PRODUCER_SHA`        | Full commit ID of the trusted Rolling Release revision running the calculation |
| `ROLLING_RELEASE_SOURCE_INSTALLATION` | ID of the app installation on the one selected repository                      |
| `ROLLING_RELEASE_SOURCE_APP_SECRET`   | App secret supplied from a protected environment                               |
| `ROLLING_RELEASE_SOURCE_PULLS`        | Comma-separated candidate PR numbers since the stable boundary                 |

Run `release-log source-preview` from the clone. The planner fetches each specified PR from Source, binds it to its recorded landing and requires exactly one verified association for every commit in the range. Missing or extra candidates, duplicate landings, mismatched trees and unsupported stacks stop the preview. Source reports the proposed version, PR membership, notes and generated file hashes. It does not need a GitHub token. The Git data path requires independent read access to the Source clone and remote. Keep that access scoped for private repositories.

For an approved disposable pilot, the owner can register private app `lhajoosten/rolling-release` and install it on the one selected repository. Grant exactly `contents:read` and `pulls:read`. Preview and landing inspection require that single-repository read-only grant. Evaluate `contents:write` and `pulls:create` only in the writer pilot. Add `surfaces:write` only if a reviewed workflow requires an app card or status. Keep the app secret and temporary installation token separate from registry credentials. This flow uses no webhook or external service.

## Disposable pilot with an existing five-grant app

The default installation mode requires exactly `contents:read` and `pulls:read`. To use Luc's existing Rolling Release app in an owner-approved disposable repository, set `ROLLING_RELEASE_SOURCE_MODE=disposable-pilot`. Independently set `ROLLING_RELEASE_SOURCE_PILOT_REPOSITORY` and `ROLLING_RELEASE_SOURCE_PILOT_INSTALLATION` from the approved pilot record. Both must exactly match the selected repository and installation. Keep those approval settings in trusted operator configuration.

The app installation must cover exactly that repository and return exactly `contents:read`, `contents:write`, `pulls:read`, `pulls:create`, and `surfaces:write`, with a valid short-lived expiry. The [Source minting API](https://source.tanstack.com/docs/apps/build#the-routes-of-the-app-server) documents tokens with the installation's grants. The pilot credential retains its remote write permissions. The CLI keeps it in memory and restricts its own requests to the two read routes for pull details and stable-tag release details. The app secret is used only against the exact installation's token endpoint. Proposal updates, tagging and publication remain disabled. Unset the pilot mode and approval settings to return to the minimal-scope default.

## Offline parity preview

Set `ROLLING_RELEASE_SOURCE_EVIDENCE` to a JSON file outside the checkout and omit the app credentials. Use the same repository and producer settings. The command accepts schema 1 with `repository`, `branch` equal to `main`, full `source` and `baseline` IDs, `previousVersion` without the v prefix or null, and `pulls`. Each row includes `repository`, `base` equal to `main`, `state` equal to `merged`, `headRef`, full `head`, `landing` and first `parent` IDs, positive `number`, `title`, `body` and nullable `author`. The checkout must match `source`. This operator-supplied format retains GitHub rendering for byte comparison. Use the installation preview for Source links.

## Inspect an original landing

With the installation settings, set `ROLLING_RELEASE_SOURCE_PROPOSAL` to the merged proposal number, `ROLLING_RELEASE_SOURCE_LANDING` to its expected full landing ID and `ROLLING_RELEASE_SOURCE_BOT` to the expected app login (`rolling-release[app]` for the pilot). Keep the original PR membership and producer revision. Run `release-log source-check-landing`. It replays the plan at the landing's first parent, compares the complete generated tree and compares any visible release and tag against that landing. It works after main advances. An invisible release may be absent or a draft outside the app's read permissions. A visible draft and a published release are reported separately. An enabled OCI image is reported as unverified.

If any existing output conflicts, stop and retain it for the maintainer. Record the original proposal, landing, version and verified output details before retrying. Never move a tag, overwrite an artifact, or use the latest main tip as the retry target.

The [read-only Source workflow example](../examples/source-quality.ts) runs this project's standard verification. Copy it under `.source/workflows/` in a disposable checkout, with the appropriate verification command for the consumer. It has no publication permissions or credentials. Removing the example workflow and Source settings rolls back the preview setup.

## Create-only proposal and protected publication rehearsal

Only in the approved private `lhajoosten/source-app-pilot` installation, explicitly set `ROLLING_RELEASE_SOURCE_CREATE_PROPOSAL=true` in disposable mode and run `release-log source-propose` from current main. Use the original merged PR list and the same producer revision pinned by the protected workflow. The writer opens `release/next` as a draft and reuses an exact open proposal in its current state. It only creates an absent ref. If Source retains the branch after merge, clear the completed branch through the normal forge flow before opening the next draft.

An authorized developer or admin marks the draft ready and merges it through Source. Existing repository rules still apply. Rolling Release uses the native merge and protected main run without a separate review API or approval setting. The normal policy requires a pull request, an up-to-date branch, linear history, and protected `v*` tags. The [protected publication workflow](../examples/source-publish.ts) is a template for pilot main.

The protected main push trigger excludes direct CI pushes with `skipCiPushes`. Source’s pull-required branch rule governs the merge. The publisher requires the landed release record to be new relative to the push base, regenerates the exact tree, and checks that the single landing remains on protected main. The job never calls a PR endpoint. It creates the tag at that landing and publishes the matching release notes. A matching tag or release is reused. Conflicts, drafts, and asset or image publication stop this notes-only pilot. Retry an ordinary release by rerunning its exact protected landing job.

PR #8's original private `v0.1.0` recovery is the only manual exception. After the corrected workflow is reviewed and merged, keep publication disarmed, set `ROLLING_RELEASE_RETRY_LANDING=5bdc1ecfeb014c0adff8b866625abab33898cf7f`, and start the protected manual workflow on `main`. A successful read-only run must confirm that exact landing and version before arming its separate publication attempt. Use the runtime forge base and the runner's checkout origin. Keep the existing native protection rules in force and remove the temporary pilot variables after the test.

A protected checkout can have complete commit history without a local copy of the just-published tag. The publisher accepts that one remote-only tag only when its canonical target matches the exact release landing. Other stable tags and any locally present release tag must match the remote. For a rehearsal that must only reuse an existing release, set `ROLLING_RELEASE_SOURCE_REQUIRE_EXISTING=true` on the protected command. It validates the existing tag and published release before it can return success, and cannot create either.
