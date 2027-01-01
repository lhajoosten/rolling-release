#!/usr/bin/env bash
# Run from the consumer checkout on a disposable Linux runner, on trusted main only.
set -euo pipefail
case "${ROLLING_RELEASE_PROVIDER:?select source or github}" in
  source) repository=${TSS_REPO:?expected Source owner/name} ;;
  github) repository=${GITHUB_REPOSITORY:?expected GitHub owner/name} ;;
  *) exit 2 ;;
esac
[[ $(git symbolic-ref --short HEAD) == main ]]
[[ $(git rev-parse --is-shallow-repository) == false ]]
[[ $(git rev-parse HEAD) == "${RR_EXPECTED_SHA:?expected checkout commit}" ]]
root=$(git rev-parse --show-toplevel)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
# The installer receives no forge or registry credentials or caller npm configuration.
env -i PATH="$PATH" HOME="$scratch" GIT_TERMINAL_PROMPT=0 bash -eu <<'INSTALL'
cd "$HOME"
revision=7afedf72b578cd656ecfe23f89d61bd33c47bc12
git init -q provider
git -C provider fetch -q --depth=1 https://source.tanstack.com/@lhajoosten/rolling-release.git "$revision"
git -C provider checkout -q --detach FETCH_HEAD
test "$(git -C provider rev-parse HEAD)" = "$revision"
npm install --prefix "$HOME/tools" --ignore-scripts --no-audit --no-fund pnpm@12.31.0
cd provider
"$HOME/tools/node_modules/.bin/pnpm" install --prod --ignore-scripts --frozen-lockfile --reporter=silent
INSTALL
unset TSS_TOKEN GH_TOKEN ROLLING_RELEASE_REGISTRY_AUTHORIZATION ROLLING_RELEASE_SOURCE_OCI_AUTHORIZATION
node "$scratch/provider/src/cli.ts" plan --root "$root" --repository "$repository" --live --status-json
