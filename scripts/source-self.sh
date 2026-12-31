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
[[ $(pnpm --version) == 12.31.0 ]]
pnpm install --prod --ignore-scripts --frozen-lockfile --reporter=silent
node src/cli.ts plan --root . --repository lhajoosten/rolling-release --live --status-json | tee "$HOME/status.json"
check_main "$1"
node scripts/self-plan.ts "$1" "$2" < "$HOME/status.json"
