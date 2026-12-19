#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $(uname -s) == Darwin && $(id -u) != 0 && $# == 1 ]] || { echo "Usage on macOS: bash scripts/setup-mac.sh https://vault.example.org" >&2; exit 1; }
unset NODE_OPTIONS NODE_PATH NAPI_RS_NATIVE_LIBRARY_PATH
node -e 'if(process.versions.node.split(".")[0]!=="24")throw Error("Node 24 required")'
command -v codex >/dev/null
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix scripts/mac --ignore-scripts --include=optional --no-audit --no-fund
exec node scripts/mac.mjs setup "$1"
