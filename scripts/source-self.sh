#!/usr/bin/env bash
# Disposable protected Source runner. The caller supplies an empty temporary HOME.
set -euo pipefail
repo=https://source.tanstack.com/@lhajoosten/rolling-release.git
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
pnpm install --ignore-scripts --frozen-lockfile --reporter=silent
# The native validator runs with a fresh HOME. Reuse only the disposable
# runner's pnpm data and metadata, without passing credentials to validation.
mkdir "$HOME/tools"
printf '#!/bin/bash\nexport XDG_CACHE_HOME=%q XDG_DATA_HOME=%q\nexec %q "$@"\n' "$HOME/.cache" "$HOME/.local/share" "$(command -v pnpm)" > "$HOME/tools/pnpm"
chmod 700 "$HOME/tools/pnpm"
export PATH="$HOME/tools:$PATH"
node scripts/source-self.ts "$1" "$2"
check_main "$1"
