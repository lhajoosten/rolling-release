# Docker Hub build metadata

Run `src ci start docker-hub-metadata --ref main` to prepare a three-day Bake artifact from protected main. The job has no registry login, network access or write permissions. Verify the artifact against the same revision before use. From a clean checkout, reproduce the definition and inspect the resolved tags with Docker Buildx.

```sh
sh .source/docker-hub.sh > docker-hub.json
docker buildx bake -f docker-hub.json --print
```

`docker buildx bake -f docker-hub.json --load` builds locally for Linux amd64. Inspect the revision and description labels and test the resulting images before distributing them. Only publish a version tag for a verified release of the same commit. This job never moves `latest` or creates release tags.

## Stable images from protected Source releases

Use this repository's publisher for `rolling-release`, `lint-gate` and `upkeep-bot`. The project name selects a fixed public repository under `lhajoosten`. The Source release must already exist. Obtain the full merge commit from the reviewed release PR. The protected manual workflow can perform the public preflight and retain a three-day plan without registry credentials.

```sh
src ci start docker-hub-release-plan --ref main -f project="$PROJECT" -f tag="$TAG" -f landing="$LANDING"
```

On an authorized Linux amd64 builder with Node 26, Git, tar and Docker Buildx, run from a reviewed Rolling Release checkout. The first command only reads public evidence. The second builds locally. The third rebuilds, runs the checks and **publishes one public version** using Docker's existing login.

```sh
node .source/publish-image.mjs --plan "$PROJECT" "$TAG" "$LANDING"
node .source/publish-image.mjs --build "$PROJECT" "$TAG" "$LANDING"
node .source/publish-image.mjs --push "$PROJECT" "$TAG" "$LANDING"
```

The publisher verifies the stable tag on main, review file hashes, merged proposal, original tree and matching release notes. The context is archived from that exact commit. Rolling Release installs the pnpm version recorded by the released package. Lint Gate compiles the locked CLI inside a pinned Rust builder. Upkeep uses its released multistage recipe. The plan reports a Dockerfile checksum, distinct from the final image digest.

Use a single writer per version. Docker Hub's tag lookup and push are separate operations. The publisher checks the destination again immediately before push and refuses existing tags. It runs the CLI offline as a non-root user and checks the OCI labels before pushing. It pulls by digest and checks the image ID and registry record afterwards. It never writes `latest`, moves Git tags or changes a Source release.

Save the printed digest. After an interrupted push, inspect Docker Hub and verify the recorded digest before considering another build.

```sh
node .source/publish-image.mjs --verify "$PROJECT" "$TAG" "$LANDING" "$DIGEST"
```

The metadata and plan workflows use no registry writer. The optional manual builder uses its own Docker login.

## Publish after a Source release merge

The protected `rolling-release` workflow publishes the reviewed Source tag and release, then tests the Linux amd64 image offline. It exports an untagged Docker archive as the three-day `release-image` artifact and records its SHA-256 in the job output `archiveSha256`. The hosted builder has no registry writer. A successful build alone does not mean an image was pushed.

For a build-only check, set `LANDING` to the full release merge SHA and run `src ci start rolling-release --ref main -f imageCheck="$LANDING"`. To recover a missing release, verify the latest reviewed landing first and use `-f retryLanding="$LANDING"` instead. Recovery can publish the Source tag and release.

The temporary publisher uses an authenticated local Docker engine. From a reviewed checkout, set `TAG` to the exact stable version including the v prefix. Run the preflight first. If the destination is missing, the second command rebuilds from that release, tests it, pushes that version only and verifies the registry digest.

```sh
node .source/publish-image.mjs --plan rolling-release "$TAG" "$LANDING"
node .source/publish-image.mjs --push rolling-release "$TAG" "$LANDING"
```

After an interruption, inspect [Docker Hub](https://hub.docker.com/r/lhajoosten/rolling-release/tags) first. If the tag exists, use `--verify rolling-release "$TAG" "$LANDING" "$DIGEST"` with the original push digest. Never replace a version or move `latest`. The archive checksum is distinct from the registry digest.
