#!/usr/bin/env bash
# Rebuild the committed revision without the working copy or its dependencies.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
[[ $(id -u) != 0 ]] || { echo 'Run as an unprivileged user.' >&2; exit 1; }
node -e 'if (process.versions.node.split(".")[0] !== "24") throw Error("Node 24 required")'
revision=$(git rev-parse --verify HEAD)
directory=$(mktemp -d "${TMPDIR:-/tmp}/relay-install.XXXXXXXX")
trap 'rm -rf -- "$directory"' EXIT
echo "Testing $revision (Node $(node -v), npm $(npm -v))"
git archive "$revision" | tar -x -C "$directory"
(
  cd "$directory"
  unset RELAY_HOME RELAY_KEY_FILE RELAY_KEY_DIR RELAY_SCOPE RELAY_TEST_ORIGIN NODE_PATH
  npm ci --ignore-scripts --no-fund --no-audit
  npm ls --all >/dev/null
  node scripts/notices.mjs THIRD_PARTY_NOTICES.txt
  node --test --test-concurrency=2
)
