#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
pnpm pack --pack-destination "$tmp"
sha256sum "$tmp"/*.tgz
npm install --prefix "$tmp" --omit=dev --ignore-scripts --no-fund --no-audit "$tmp"/*.tgz
export RR_TEST_PACKED_CLI="$tmp/node_modules/release-log/dist/src/cli.js"
(
  cd "$tmp"
  node --input-type=module -e 'import { parseSync } from "oxc-parser"; if (parseSync("index.ts","const count: number = 1").errors.length) process.exit(1)'
  for command in doctor plan propose publish image migrate; do
    "$tmp/node_modules/.bin/release-log" "$command" --help
    if "$tmp/node_modules/.bin/release-log" "$command" --invalid --status-json >status; then exit 1; fi
    node -e 'const s=JSON.parse(require("node:fs").readFileSync("status")); if(s.schema!==1||s.stage!==process.argv[1]||s.exitCode!==1||s.result!=="blocked")process.exit(1)' "$command"
  done
)
pnpm test:integration
