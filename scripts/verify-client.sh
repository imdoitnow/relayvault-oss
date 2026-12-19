#!/usr/bin/env bash
# No real credentials, Codex configuration changes or existing Chrome profiles.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
case "$(uname -s)" in
  Darwin|Linux) ;;
  *) echo "macOS or Linux required" >&2; exit 1 ;;
esac
node -e 'if(process.versions.node.split(".")[0]!=="24")throw Error("Node.js 24 required")'
[[ -d node_modules ]] || { echo "Install dependencies using npm ci --ignore-scripts first." >&2; exit 1; }
unset RELAY_TOKEN_FILE RELAY_BROWSER_DIR RELAY_TEST_SECOND_CHANNEL RELAY_HOME RELAY_SCOPE
export RELAY_BROWSER_CHANNEL=chrome
echo "RelayVault client smoke test · $(uname -s) $(uname -m) · $(node -v)"
node --test --test-concurrency=1 mac.test.js client-origin.test.js browser-mcp.test.js continuation.test.js
