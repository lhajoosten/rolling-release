# Protected Source releases for Cargo consumers

These scripts run from a separately pinned, reviewed Rolling Release checkout with Node 26 and its frozen dependencies. They are not in the v2.0.0 distribution. The target list in `scripts/source-target.mjs` binds each enrolled repository to its Source ID, allowed merger and ecosystem. Keep the target literal in the protected caller. Never accept it from a PR or a workflow input.

## Proposal

Use a disposable, full consumer checkout on protected main with all stable tags. Verify the native origin, event SHA and push range as in the [protected workflow](https://source.tanstack.com/@lhajoosten/rolling-release/blob/fe97c182df4dc18b9b86ed40671cb4b2b37981fe/.source/workflows/rolling-release.ts). Skip planning when the review record changed. Keep the job token scoped to the consumer. Use the canonical public Source origin for planning after verifying the native checkout. Supply the [approved Cargo snapshot](https://source.tanstack.com/@lhajoosten/rolling-release/blob/fe97c182df4dc18b9b86ed40671cb4b2b37981fe/README.md#offline-cargo-proposals-on-main) and pinned Rust toolchain. Keep the tool checkout and temporary home outside the consumer.

Run in the `plan` job in the step named `Generate the proposal using the protected Source transport` of the `rolling-release` workflow. A manual preview must use `preview` in place of `push`.

```sh
HOME="$(mktemp -d)" node "$tool/scripts/source-self.ts" "$head" push lhajoosten/upkeep-bot
```

The separate App worker uses a clean checkout with the canonical origin and the same pins. It checks the successful native push run on main, regenerates the proposal and compares the repository, source, head and digest before requesting installation access. Only the installed App can open the draft. For the first draft the receipt argument is empty.

```sh
node "$tool/scripts/source-app-draft.ts" "$head" '' lhajoosten/upkeep-bot
```

Keep the installation credential outside CI. A preview or local proposal alone cannot authorize a write. Lint Gate requires its own reviewed caller, target `lhajoosten/lint-gate`, complete Git originals, stable package baseline and cache pin.

## Publication

Use a separate protected main push job only when the review record changed and the push base is the single parent. Verify the native checkout and fetch the stable tags. Preserve the native origin. Use the job token with tag permission and PR access. The worker checks the merged App PR, release tree, baseline, exact Cargo edits and changelog before publishing.

```sh
RR_LANDING="$head" node "$tool/scripts/source-publish.mjs" lhajoosten/upkeep-bot
```

Keep `release-receipt.json` and `.rolling-release/review.json` in the protected job artifact. Retry only on the same Cargo release landing.

## Docker Hub boundary

Image publication needs separate registry authorization. The Source publisher does not upload images. Build the verified tagged commit in a credential-free job, test the Linux AMD64 image offline and bind its checksum, revision and version to the protected run. A subsequent protected writer must verify that run and the immutable tag policy before receiving the repository-scoped `DOCKER_HUB_TOKEN`. Require a confirmed Docker Hub username, an isolated credential store, HTTPS access to the registry and authentication endpoints, and a supported build and push client. Stop on a conflicting version. Verify a matching existing version by digest without pushing again. For a new version, push only the approved repository and exact version, pull by digest and check the revision and CLI version. Never expose registry credentials to consumer build steps or the App worker.
