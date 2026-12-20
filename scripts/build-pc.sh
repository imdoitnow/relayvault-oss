#!/usr/bin/env bash
# Build from a clean source checkout on Linux. No elevated build steps.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/app/scripts" "$tmp/app/extension" "$tmp/app/web" dist
cp package{,-lock}.json LICENSE "$tmp/app/"
cp account.js admin.js agent-login.js audit.js backup.js client-origin.js continuation.js credentials.js isolated.js mcp.js scope.js service-access.js vault.js web-login.js "$tmp/app/"
cp extension/form.js "$tmp/app/extension/"
cp web/{index.html,app.js,style.css,pc.html,pc.js} "$tmp/app/web/"
cp scripts/{pc,pc-*,browser-mcp,device-worker,device,ego,setup-ego,windows,windows-trust,windows-update,notices}.mjs "$tmp/app/scripts/"
cp -r windows "$tmp/"
cp scripts/remove-connect.mjs "$tmp/"
cd "$tmp/app"
npm ci --ignore-scripts --no-fund --no-audit --omit=dev
node scripts/notices.mjs THIRD_PARTY_NOTICES.txt
node --input-type=module -e 'import "./scripts/pc-service.mjs"; import "./scripts/pc-client.mjs"'
# Share the same runtime with signed updates, without shipping the PC service.
node --input-type=module >../windows/setup/remote-files.txt <<'JS'
import { files } from "./scripts/windows-update.mjs";
for (const path of [...files, "scripts/windows-update.mjs", "scripts/windows-trust.mjs",
  "package.json", "package-lock.json", "LICENSE", "THIRD_PARTY_NOTICES.txt"]) console.log(path);
JS
python3 - <<'PY'
from pathlib import Path
import zipfile, json, hashlib
index = {}
names = Path("../windows/setup/remote-files.txt").read_text().splitlines()
names += [p.as_posix() for p in Path("node_modules").rglob("*") if not p.is_symlink() and p.is_file()]
with zipfile.ZipFile("../RelayVault-Connect.zip","x") as out:
    for name in sorted(names + ["Connect-RelayVault.cmd", "Remove-RelayVault.cmd", "scripts/remove-connect.mjs"]):
        if name.endswith(".cmd") and "/" not in name:
            data = Path("../windows",name).read_bytes().replace(b"\r\n",b"\n").replace(b"\n",b"\r\n")
        elif name == "scripts/remove-connect.mjs":
            data = Path("../remove-connect.mjs").read_bytes()
        else:
            data = Path(name).read_bytes()
        index[name] = hashlib.sha256(data).hexdigest()
        info = zipfile.ZipInfo("RelayVault-Connect/"+name)
        info.external_attr = 0o100644 << 16
        out.writestr(info,data,compress_type=zipfile.ZIP_DEFLATED)
    out.writestr(zipfile.ZipInfo("RelayVault-Connect/connect-files.json"),json.dumps(index),compress_type=zipfile.ZIP_DEFLATED)
    out.extractall("../verify")
PY
(cd ../verify/RelayVault-Connect && node --input-type=module <"$root/scripts/verify-remote-zip.mjs")
cp ../RelayVault-Connect.zip "$root/dist/"
(cd "$root/dist" && sha256sum RelayVault-Connect.zip >RelayVault-Connect.zip.sha256)
if [[ ${1:-} == --remote-only ]]; then exit 0; fi
curl -fsSL https://registry.npmjs.org/node-win-x64/-/node-win-x64-24.24.0.tgz -o ../win.tgz
[[ $(openssl dgst -sha512 -binary ../win.tgz | openssl base64 -A) == '3ZX45wc1m2tT3N/wBIqR2WlsmrdjJXJmjx99iR8PeYEdf0ZnYdSGPXITCanxm9fWG9fGSvi7YePeBhoiM4lqvw==' ]]
tar -xOf ../win.tgz package/bin/node.exe >node.exe
curl -fsSL https://raw.githubusercontent.com/nodejs/node/v24.24.0/LICENSE -o NODE-LICENSE
echo '0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b  NODE-LICENSE' | sha256sum -c
cd ../windows
export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
go mod download
go mod verify
GOOS=windows go vet ./host
cp "$(go env GOROOT)/LICENSE" ../app/GO-LICENSE
for dep in sys term; do cp "$(go list -m -f '{{.Dir}}' golang.org/x/$dep)/LICENSE" "../app/GO-$dep-LICENSE"; done
go build -mod=readonly -trimpath -o ../app/RelayVaultHost.exe ./host
python3 - <<'PY'
from pathlib import Path
import zipfile
with zipfile.ZipFile("setup/payload.zip","x") as out:
    for p in sorted(Path("../app").rglob("*")):
        if p.is_symlink() or not p.is_file(): continue
        info=zipfile.ZipInfo(p.relative_to("../app").as_posix())
        info.external_attr=0o100644 << 16
        out.writestr(info,p.read_bytes(),compress_type=zipfile.ZIP_DEFLATED)
PY
go vet ./setup
go build -mod=readonly -trimpath -o "$root/dist/RelayVault-Setup.exe" ./setup
cd "$root/dist"
sha256sum RelayVault-Setup.exe > RelayVault-Setup.exe.sha256
