# TanStack Source preview and pilot

[Issue 247](https://source.tanstack.com/@lhajoosten/rolling-release/issues/247) covers the migration. Source can preview releases and inspect a landed proposal. All Source release writes are disabled pending a disposable repository pilot. The corresponding architecture decision in `docs/adr/0006-source-release-cycle.md` records the verified API surface and the rollout gates.

## Preview with an installation

Use a complete local Source clone with canonical HTTPS `origin`, all stable tags, and the current Source `main` commit checked out. Make the commits for the recorded PR heads available locally. Configure `startSha` in `.rolling-release/config.json` for a first release without a stable tag.

| Setting                               | Value                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `ROLLING_RELEASE_SOURCE_REPOSITORY`   | Exact Source repository, for example `acme/widget`                             |
| `ROLLING_RELEASE_PRODUCER_SHA`        | Full commit ID of the trusted Rolling Release revision running the calculation |
| `ROLLING_RELEASE_SOURCE_INSTALLATION` | ID of the app installation on picked repositories                              |
| `ROLLING_RELEASE_SOURCE_APP_SECRET`   | App secret supplied from a protected environment                               |
| `ROLLING_RELEASE_SOURCE_PULLS`        | Comma-separated candidate PR numbers since the stable boundary                 |

Run `release-log source-preview` from the clone. The planner fetches each specified PR from Source, binds it to its recorded landing and requires exactly one verified association for every commit in the range. Missing or extra candidates, duplicate landings, mismatched trees and unsupported stacks stop the preview. Source reports the proposed version, PR membership, notes and generated file hashes. It does not need a GitHub token. The Git data path requires independent read access to the Source clone and remote. Keep that access scoped for private repositories.

For an approved disposable pilot, the owner can register private app `lhajoosten/rolling-release` and install it on picked repositories. Start with `contents:read` and `pulls:read`. The client rejects grants for all repositories, grants that omit the selected repository, and grants that include `pulls:merge`. Evaluate `contents:write` and `pulls:create` only in the writer pilot. Add `surfaces:write` only if a reviewed workflow requires an app card or status. Keep the app secret and temporary installation token separate from registry credentials. This flow uses no webhook or external service.

## Offline parity preview

Set `ROLLING_RELEASE_SOURCE_EVIDENCE` to a JSON file outside the checkout and omit the app credentials. Use the same repository and producer settings. The command accepts schema 1 with `repository`, `branch` equal to `main`, full `source` and `baseline` IDs, `previousVersion` without the v prefix or null, and `pulls`. Each row includes `repository`, `base` equal to `main`, `state` equal to `merged`, `headRef`, full `head`, `landing` and first `parent` IDs, positive `number`, `title`, `body` and nullable `author`. The checkout must match `source`. This operator-supplied format retains GitHub rendering for byte comparison. Use the installation preview for Source links.

## Inspect an original landing

With the installation settings, set `ROLLING_RELEASE_SOURCE_PROPOSAL` to the merged proposal number, `ROLLING_RELEASE_SOURCE_LANDING` to its expected full landing ID and `ROLLING_RELEASE_SOURCE_BOT` to the expected app login (`rolling-release[app]` for the pilot). Keep the original PR membership and producer revision. Run `release-log source-check-landing`. It replays the plan at the landing's first parent, compares the complete generated tree and compares any visible release and tag against that landing. It works after main advances. An invisible release may be absent or a draft outside the app's read permissions. A visible draft and a published release are reported separately. An enabled OCI image is reported as unverified. The inspection reports `approvalVerified: false`; merger metadata and exact bytes cannot establish approval authority on their own.

If any existing output conflicts, stop and retain it for the maintainer. Record the original proposal, landing, version and verified output details before retrying. Never move a tag, overwrite an artifact, or use the latest main tip as the retry target.

The [read-only Source workflow example](../examples/source-quality.ts) runs this project's standard verification. Copy it under `.source/workflows/` in a disposable checkout, with the appropriate verification command for the consumer. It has no publication permissions or credentials. Removing the example workflow and Source settings rolls back the preview setup.
