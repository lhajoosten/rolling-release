# Source pilot and architecture decision 247

Status at snapshot `65117e21637e93b5e2c643aa706843e7fc43ed2a` is **blocked for writes**. No disposable repository, app installation, live API, CI, test command or publication was exercised in this snapshot. No run, PR or artifact evidence is available. This is a partial implementation.

## Decision

Use the existing planner, version adapters, changelog insertion and review serialization for offline comparison. Never authorize publication from a snapshot. The current renderer retains GitHub links for byte comparison. Do not publish this output as native Source notes.

## Consumer preview

Use a complete local clone with all stable tags and the captured main commit checked out. Set `ROLLING_RELEASE_PROVIDER=source`, `ROLLING_RELEASE_SOURCE_REPOSITORY=acme/widget`, `ROLLING_RELEASE_PRODUCER_SHA` to the full reviewed producer commit and `ROLLING_RELEASE_SOURCE_EVIDENCE` to a JSON file outside the checkout. Run `release-log source-preview` without credentials.

Supply schema 1 with `repository`, `branch` equal to `main`, full `source` and `baseline` IDs, `previousVersion` without the v prefix or null, and `pulls`. Each row requires `repository`, `base` equal to `main`, `state` equal to `merged`, `headRef`, full `head`, `landing` and first `parent` IDs, positive `number`, `title`, `body` and nullable `author`. For bootstrap set `startSha` in `.rolling-release/config.json`. Evidence is operator supplied and unauthenticated. Only single linear landings with matching head trees are supported. Shared landings and merge commits block. The JSON result reports membership, notes and file hashes or pending status.

## Capability matrix and rollout

- Git ancestry and tag peeling use local Git. Remote tag completeness, app tag creation and protection remain unverified.
- PR association, squash and stack metadata, immutable revisions, landing identity and human approval require independent Source evidence. No automatic collection or title correction is enabled.
- Exclusive bot creation and updates of `release/next`, deletion protection, stale approval dismissal, conditional updates and required checks remain unverified. Keep the writer disabled.
- Release list, get, draft, create, publish, latest and prerelease behavior, artifact upload and app access are unverified. Stop before tagging. No registry is enabled.
- Protected CI identity, fork isolation, concurrency and installation token scope, expiry and revocation remain unverified. No privileged workflow is installed.

For an owner-approved disposable pilot, privately register `lhajoosten/rolling-release` on selected repositories. Evaluate `contents:read`, `contents:write`, `pulls:read` and `pulls:create` individually. Omit `pulls:merge` and avoid `surfaces:write` unless needed. Keep app secrets, installation tokens and registry credentials separate. Do not substitute personal access. Consult [Apps](https://source.tanstack.com/docs/apps/build), [CI identity](https://source.tanstack.com/docs/apps/ci-identity), [REST](https://source.tanstack.com/docs/rest) and [Releases](https://source.tanstack.com/docs/releases).

Before enabling anything, record disposable run URLs, app permission results, rejected human branch writes, reviewed revision and landing IDs. Rehearse one serialized writer, human merge, exact landing tag, reviewed notes and OCI digest verification. Retry against the original merged PR after main advances. Compare each existing output independently and stop on conflicts. Never move a tag. Until these gates are implemented and demonstrated, preserve partial outputs for manual inspection and keep Source disabled. Remove the preview job to roll back. Existing GitHub workflows remain independent.
