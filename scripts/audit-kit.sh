#!/usr/bin/env bash
# Build a local review packet from the isolated first-publication history.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
[[ $# == 1 && -d $1 ]] || { echo "Usage: bash scripts/audit-kit.sh OUTPUT_DIRECTORY" >&2; exit 1; }
out=$(realpath -e "$1")
tree=$(git rev-parse 'HEAD^{tree}')
tmp=$(mktemp -d "$out/.relay-review.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
kit="$tmp/relayvault-review"
mkdir "$kit"
bash scripts/public-bundle.sh "$tmp"
mv "$tmp"/relayvault-public-*.bundle "$kit/source.bundle"
git clone -qb main "$kit/source.bundle" "$tmp/relayvault-local"
(
  cd "$tmp/relayvault-local"
  git fsck --full
  [[ $(git rev-list --count --all) == 1 && $(git rev-parse 'HEAD^{tree}') == "$tree" ]]
  git rev-parse HEAD > "$kit/REVISION"
  cp docs/audit.ko.md SECURITY.md "$kit/"
  for part in core mac; do
    dir=.
    if [[ $part == mac ]]; then dir=scripts/mac; fi
    npm --prefix "$dir" sbom --package-lock-only --omit=dev --sbom-format=cyclonedx > "$kit/$part.cdx.json"
    node --input-type=module - "$dir/package-lock.json" "$kit/$part.cdx.json" <<'NODE'
import { readFileSync } from "node:fs";
const [lock, bom] = process.argv.slice(2).map(p => JSON.parse(readFileSync(p)));
const ids = new Set(bom.components.map(c => c.name + "@" + c.version));
for (const [path, pin] of Object.entries(lock.packages)) {
  if (!path || pin.dev) continue;
  const id = (pin.name ?? path.split("node_modules/").at(-1)) + "@" + pin.version;
  if (!ids.has(id)) throw Error("Missing component " + id);
}
console.log(process.argv[2], ids.size, "unique components");
NODE
  done
)
(cd "$kit"; sha256sum REVISION source.bundle *.md *.cdx.json > SHA256SUMS)
name="relayvault-review-$(cut -c1-12 "$kit/REVISION").tar.gz"
tar --owner=0 --group=0 --numeric-owner -czf "$tmp/$name" -C "$tmp" relayvault-review
ln -T "$tmp/$name" "$out/$name"
sha256sum "$out/$name"
