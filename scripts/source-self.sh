#!/usr/bin/env bash
# Disposable protected Source runner. Keep native Git and package-manager trust in the job.
set -euo pipefail
repo=origin
check_main() {
  [[ $(git symbolic-ref --short HEAD) == main ]]
  [[ $(git rev-parse --is-shallow-repository) == false ]]
  [[ $(git rev-parse HEAD) == "$1" ]]
  [[ $(git ls-remote --exit-code "$repo" refs/heads/main | cut -f1) == "$1" ]]
}
check_main "$1"
[[ $2 == push || $2 == preview ]]
# A full main checkout can still omit the side history of the migration squash.
# Fetch objects only. The planner matches every original against native evidence.
if [[ -n $(git ls-remote "$repo" refs/heads/v2-migration) ]]; then
  git fetch --no-tags --no-write-fetch-head "$repo" refs/heads/v2-migration
fi
# Install the same native pnpm for both the online bootstrap and the isolated
# offline validator. A setup shim can depend on the original runner HOME.
tools=$(mktemp -d)
npm install --prefix "$tools" --ignore-scripts --no-audit --no-fund @pnpm/exe.linux-x64@12.31.0
binary="$tools/node_modules/@pnpm/exe.linux-x64/pnpm"
printf 'd9d7cef4b3e9292956558252e9a5c354af1fd4eca9ef5f5d2d7cfffb34f8877b  %s\n' "$binary" | sha256sum -c -
printf '#!/bin/bash\nexport XDG_CACHE_HOME=%q XDG_DATA_HOME=%q\nexec %q "$@"\n' "$tools/cache" "$tools/data" "$binary" > "$tools/pnpm"
chmod 700 "$tools/pnpm"
export PATH="$tools:$PATH"
[[ $(pnpm --version) == 12.31.0 ]]
# The hosted runner can supply its own registry and policy settings. Seed
# metadata with the validator's exact clean configuration and public registry.
registry=https://registry.npmjs.org/
args=(install --frozen-lockfile --ignore-scripts --ignore-pnpmfile)
seed=$(mktemp -d)
mkdir "$tools/check"
cp package.json pnpm-lock.yaml pnpm-workspace.yaml "$tools/check/"
env -i PATH="$PATH" HOME="$seed" NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-}" SSL_CERT_FILE="${SSL_CERT_FILE:-/etc/ssl/certs/ca-certificates.crt}" pnpm "${args[@]}" --registry="$registry"
printf 'Registry metadata entries: '
find "$tools/cache/pnpm/v12" -name '*.jsonl' -type f | wc -l
sha256sum pnpm-lock.yaml pnpm-workspace.yaml
(cd "$tools/check" && env -i PATH="$PATH" HOME="$(mktemp -d)" pnpm "${args[@]}" --offline)
# The job provides its own transport. Verify the native ref before recording
# the canonical public origin for offline snapshot checks in this checkout.
[[ $TSS_REPO == lhajoosten/rolling-release ]]
[[ $(git remote get-url origin) == */lhajoosten/rolling-release.git || $(git remote get-url origin) == */@lhajoosten/rolling-release.git || $(git remote get-url origin) == */@lhajoosten/rolling-release || $(git remote get-url origin) == */lhajoosten/rolling-release ]]
git remote rename origin protected-source
git remote add origin https://source.tanstack.com/@lhajoosten/rolling-release.git
repo=protected-source
HOME="$(mktemp -d)" GIT_TERMINAL_PROMPT=0 node scripts/source-self.ts "$1" "$2"
check_main "$1"
