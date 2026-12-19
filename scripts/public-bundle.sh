#!/usr/bin/env bash
# First publication only. Never copy development refs, metadata or remotes.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
[[ $# == 1 && -d $1 && -z $(git status --porcelain) ]] || exit 1
out=$(realpath -e "$1")
revision=$(git rev-parse HEAD)
dest="$out/relayvault-public-${revision:0:12}.bundle"
tmp=$(mktemp -d "$out/.relay-public.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
archive=$(bash scripts/package-source.sh "$tmp")
tree=$(git rev-parse "$revision^{tree}")
(
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
  git init -q --template= -b main "$tmp/source"
  cd "$tmp/source"
  tar -xzf "$archive" --strip-components=1
  git -c core.autocrlf=false add -f .
  [[ $(git write-tree) == "$tree" ]] || { echo "Review source manifest and file modes" >&2; exit 1; }
  export GIT_AUTHOR_NAME='RelayVault contributors' GIT_AUTHOR_EMAIL='contributors@relayvault.invalid'
  export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
  git -c commit.gpgSign=false commit -qm "Initial RelayVault source alpha"
  [[ $(git rev-list --count --all) == 1 && -z $(git remote) ]]
  node scripts/check-history.mjs
  git bundle create "$tmp/public.bundle" refs/heads/main
  git bundle verify "$tmp/public.bundle"
)
ln "$tmp/public.bundle" "$dest"
printf '%s\n' "$dest"
