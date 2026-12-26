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

With the installation settings, set `ROLLING_RELEASE_SOURCE_PROPOSAL` to the merged proposal number, `ROLLING_RELEASE_SOURCE_LANDING` to its expected full landing ID and `ROLLING_RELEASE_SOURCE_BOT` to the expected app login (`rolling-release[app]` for the pilot). Keep the original PR membership and producer revision. Run `release-log source-check-landing`. It replays the plan at the landing's first parent, compares the complete generated tree and compares any visible release and tag against that landing. It works after main advances. An invisible release may be absent or a draft outside the app's read permissions. A visible draft and a published release are reported separately. An enabled OCI image is reported as unverified. The inspection reports `approvalVerified: false`; merger metadata and exact bytes cannot establish approval authority on their own.

If any existing output conflicts, stop and retain it for the maintainer. Record the original proposal, landing, version and verified output details before retrying. Never move a tag, overwrite an artifact, or use the latest main tip as the retry target.

The [read-only Source workflow example](../examples/source-quality.ts) runs this project's standard verification. Copy it under `.source/workflows/` in a disposable checkout, with the appropriate verification command for the consumer. It has no publication permissions or credentials. Removing the example workflow and Source settings rolls back the preview setup.

## Create-only proposal and protected publication rehearsal

Only in the approved private `lhajoosten/source-app-pilot` installation, explicitly set `ROLLING_RELEASE_SOURCE_CREATE_PROPOSAL=true` in disposable mode and run `release-log source-propose` from a checkout of current main. Use the same original merged PR list and producer SHA as preview. The writer opens the exact app-authored PR as a draft or reuses it in its existing review state on a commit-specific branch. It never updates an existing ref.

Have a human mark the proposal ready, then have an authorized human review the exact head and merge through normal protection. Pilot main must require a pull request, an up-to-date branch, linear history and at least one non-stale approval. Protect stable tags with `v*`. The [protected publication workflow](../examples/source-publish.ts) is a template for `.source/workflows/` on pilot main. Pin the publisher checkout to a reviewed commit and configure the proposal number, approved head, original plan producer SHA, and ordinary PR list in the named pilot CI variables. The protected publisher regenerates the deterministic proposal commit and requires the original approved SHA, even when Source no longer serves the squash-merged branch. Only a protected main landing push may create a missing tag. To retry an interrupted publication, set `ROLLING_RELEASE_RETRY_LANDING` to the original landing and use the workflow's protected manual trigger. The retry requires an existing matching tag. The runtime declines artifacts or images for this notes-only pilot.

The current proposal predates workflow installation. Keep it open for exact-head human review. Installing a tracked workflow first advances main and requires a new proposal from that reviewed baseline before a normal protected merge. Hidden workflows cannot publish. Use a confirmed non-billable protected runner or obtain owner authorization for hosted CI before triggering a live publication run.

### Recover the private pilot's original pre-tag failure

[The first armed run](https://source.tanstack.com/@lhajoosten/source-app-pilot/ci/d67fe80d-8f2e-95ce-0337-67580ff63678) failed the publisher's combined job preflight before checking or writing a tag. Source marked the run protected. The old error did not name a failed predicate. The updated workflow runs the same check with redacted diagnostics even while disarmed. Source also reports `needed: 1` for PR #8's one-approval requirement when one exact-head approval is already valid.

Keep the workflow disarmed until its protected preflight passes. For the explicitly authorized PR #8 recovery only, set the proposal, approved head, original plan producer and PR list as before. Use `ROLLING_RELEASE_RETRY_LANDING=5bdc1ecfeb014c0adff8b866625abab33898cf7f` with `ROLLING_RELEASE_RECOVER_UNTAGGED=true` and start the protected manual workflow on `main`. The publisher confirms the original failed protected push and replays the exact merged tree and human approval before a missing tag can be created. Remove the temporary arming and recovery settings after the test.

The first disarmed diagnostic confirmed the run was a protected main push, but its shell ref and REST-origin checks failed. The next diagnostic passed the workflow-context guard, then Source's egress guard refused a run-token placeholder sent to the literal public host. In protected jobs, the workflow now passes the forge base from Source's verified job context and the publisher checks it against the runner environment. All authenticated REST requests use that base with redirects disabled. The app installation transport still uses the public Source API. The disarmed job runs the same read-only repository, protection, approval, historical-run, Git ref and landing checks for the original recovery before any publication can be armed. See [Source's forge client](https://source.tanstack.com/docs/ci/reference#forgectx) and [release publication from CI](https://source.tanstack.com/docs/releases#make-a-release-from-a-ci-job).
