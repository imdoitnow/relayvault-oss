#!/usr/bin/env bash
# Run from a fresh source archive as the dedicated Linux vault user.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# == 1 && $1 == https://* && $EUID != 0 && $(uname -s) == Linux ]] || {
  echo "Usage as a non-root Linux user: bash scripts/setup-server.sh https://vault.example.org" >&2
  exit 1
}
dir=${RELAY_SERVER_DIR:-"$HOME/.relayvault-server"}
if [[ -z "$dir" || "$dir" != /* || -e "$dir" || -L "$dir" ]]; then
  echo "Choose a new absolute RELAY_SERVER_DIR. Existing installations use node scripts/server.mjs start." >&2
  exit 1
fi
if [[ ! -d node_modules ]]; then
  bash scripts/install.sh
else
  npm ls --all >/dev/null
fi
node scripts/server.mjs init "$1"
exec node scripts/server.mjs start
