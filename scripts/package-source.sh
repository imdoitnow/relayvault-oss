#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
[[ $# == 1 ]] || { echo "Usage: bash scripts/package-source.sh OUTPUT_DIRECTORY" >&2; exit 1; }
out=$(realpath -e "$1")
revision=$(git rev-parse --verify HEAD)
name=relayvault-${revision:0:12}
dest="$out/$name.tar.gz"
[[ -d "$out" && ! -e "$dest" && ! -e "$dest.sha256" ]] || exit 1
tmp=$(mktemp -d "$out/.relay-package.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
git archive --format=tar --prefix="$name/" "$revision" -- \
  '*.js' '*.test.js' package.json package-lock.json .gitignore .github/workflows/verify.yml README.md LICENSE SECURITY.md Install-Windows.cmd Install-PC.cmd Try-RelayVault.html \
  extension/{manifest.json,form.js,login.html,login.js,worker.js} web/{app.js,index.html,style.css,pc.html,pc.js} 'scripts/*.mjs' 'scripts/*.sh' scripts/mac/{package.json,package-lock.json} README.en.md \
  'deploy/*.sh' 'deploy/*.mjs' 'deploy/*.md' 'deploy/*.yaml' \
  'windows/*' 'deploy/relayvault-*.service' 'docs/*.md' docs/media/{login,qa-ko,qa-en}.{gif,mp4} .github/ISSUE_TEMPLATE/feedback.md \
  | gzip -n >"$tmp/$name.tar.gz"
(cd "$tmp"; sha256sum "$name.tar.gz" >"$name.tar.gz.sha256")
ln "$tmp/$name.tar.gz" "$dest"
ln "$tmp/$name.tar.gz.sha256" "$dest.sha256"
printf '%s\n' "$dest"
