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

Hosted builds pull Docker Official Images through [Source’s documented cache](https://source.tanstack.com/docs/ci/custom-images) at `mirror.gcr.io/library`. The builder requires the original SHA-256 digest and stops if the pinned image is unavailable. Only the input registry changes. The release destination remains Docker Hub and the cache receives no registry login.

The protected `rolling-release` workflow passes the landing SHA to its `docker-hub` job only after successful native publication. A normal main update without a new review record provides no SHA. A failed publication blocks the dependent job. No release PR job can publish. The image job has no Source write grant. It runs in the production environment on protected main with its own Linux amd64 Docker daemon.

Test a published release without creating a proposal, tag, release or registry entry. Use its exact merge SHA. The image version must still be absent.

```sh
src ci start rolling-release --ref main -f imageCheck="$LANDING"
```

The job downloads checksum-pinned Docker packages, uses the [Source Docker settings](https://source.tanstack.com/docs/ci/secrets-cloudflare#build-images-with-docker), mounts the job CA only in BuildKit steps, builds from the released archive, checks the labels and runs the CLI without networking. It uses no application key. This is a build test and gives no evidence of registry write access.

Before enabling a real push, verify that the runner allows authenticated Docker Hub pushes. The documented anonymous pull path alone does not establish this. Use only a separately approved [production secret](https://source.tanstack.com/docs/ci/secrets-use) named `DOCKER_HUB_TOKEN` for Docker Hub user `lhajoosten`, with the minimum available read/write scope and no delete access. Bind it to the Authorization header of `auth.docker.io` and `registry-1.docker.io` only. Never transfer an existing login, store the value in Git or supply it as a workflow input. The job uses only a native Source placeholder in an isolated Docker configuration for the duration of the push and verification. Docker requests a scoped grant using HTTP Basic. No offline login or request-body substitution is needed. Before building in publish mode the job checks for a non-anonymous grant with pull and push for the exact repository. It discards the reply. Docker then performs its own authentication. An absent grant stops publication. Check the remote digest before retrying. The optional declaration lets build tests run without a writer. Publication fails closed when the placeholder is unavailable or authentication is rejected.

For interrupted delivery inspect Source and Docker Hub first. If the reviewed release is the latest landing and its image is still absent, resume with `src ci start rolling-release --ref main -f retryLanding="$LANDING"`. The job rechecks the native release, refuses existing image tags, pushes one stable version and verifies the returned digest and image ID. Keep one writer per version. If a tag exists, compare its digest with the original receipt before any further action. Neither this workflow nor a retry updates `latest`.
