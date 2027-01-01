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
[[ $(pnpm --version) == 12.31.0 ]]
pnpm install --ignore-scripts --frozen-lockfile --reporter=append-only
# The native validator runs with a fresh HOME. Reuse only the disposable
# runner's pnpm data and metadata, without passing credentials to validation.
tools=$(mktemp -d)
printf '#!/bin/bash\nexport XDG_CACHE_HOME=%q XDG_DATA_HOME=%q\nexec %q "$@"\n' "$HOME/.cache" "$HOME/.local/share" "$(command -v pnpm)" > "$tools/pnpm"
chmod 700 "$tools/pnpm"
export PATH="$tools:$PATH"
# The job provides its own transport. Verify the native ref before recording
# the canonical public origin for offline snapshot checks in this checkout.
[[ $TSS_REPO == lhajoosten/rolling-release ]]
[[ $(git remote get-url origin) == */lhajoosten/rolling-release.git || $(git remote get-url origin) == */@lhajoosten/rolling-release.git || $(git remote get-url origin) == */@lhajoosten/rolling-release || $(git remote get-url origin) == */lhajoosten/rolling-release ]]
git remote rename origin protected-source
git remote add origin https://source.tanstack.com/@lhajoosten/rolling-release.git
repo=protected-source
HOME="$(mktemp -d)" GIT_TERMINAL_PROMPT=0 node scripts/source-self.ts "$1" "$2"
check_main "$1"
