#!/usr/bin/env bash
# Run inside a freshly extracted source distribution as a regular user.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(id -u) != 0 ]] || { echo 'Use a regular user.' >&2; exit 1; }
[[ ! -e node_modules && ! -L node_modules ]] || { echo 'Use a new directory.' >&2; exit 1; }
node -e 'if (process.versions.node.split(".")[0] !== "24") throw Error("Node 24 required")'
npm ci --ignore-scripts --no-fund --no-audit
npm ls --all >/dev/null
node scripts/notices.mjs
node --check cli.js
node --input-type=module -e 'await import("./persistent.js"); await import("./remote.js")'
echo 'Installed. See docs/quickstart.ko.md for persistent setup or run node demo.js for a temporary local demo.'
