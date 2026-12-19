#!/usr/bin/env bash
# Read-only check from the unprivileged MCP caller on the pilot host.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
root=/srv/relayvault-pilot
revision=$(git rev-parse --verify HEAD)

fail() { printf 'Pilot check failed: %s\n' "$1" >&2; exit 1; }
[[ $EUID != 0 ]] || fail "run as the MCP caller"
check_copy() {
  local source=$1 installed=$2
  [[ -f $installed && ! -L $installed && ! -w $installed ]] || fail "$installed"
  git show "$revision:$source" | cmp -s - "$installed" || fail "$source differs from HEAD"
}
for file in agent-login.js client-origin.js continuation.js scripts/ego.mjs web-login.js isolated.js scripts/browser-mcp.mjs extension/form.js {account,admin,service-access,audit,backup,broker,cli,credentials,mcp,persistent,remote,scope,vault}.js web/{app.js,index.html,style.css} package{,-lock}.json; do
  check_copy "$file" "$root/app/$file"
done
[[ ! -e /etc/systemd/system/relayvault-runner@.service && ! -e $root/app/suite-runner.js ]] || fail "obsolete suite runner"
[[ ! -x $root/ipc/runner && ! -w $root/ipc/runner/exec.sock ]] || fail "runner socket visible to MCP user"
check_copy deploy/relayvault-qa.service /etc/systemd/system/relayvault-qa.service
for path in "$root"/{browser-app,app/browser.js,app/egress.js} /etc/systemd/system/relayvault-{browser.socket,egress.socket,browser@.service,egress.service};do
 [[ ! -e $path ]] || fail "obsolete path $path"
done
for path in "$root" "$root"/{app,app/web,ipc,node}; do
  [[ -e $path && ! -w $path ]] || fail "$path"
done
for path in "$root"/{data,keys,auth}; do
  [[ -e $path && ! -r $path && ! -w $path && ! -x $path ]] || fail "$path"
done
socket=$root/ipc/read.sock
[[ -S $socket && -w $socket && $(stat -c %a "$socket") == 660 ]] || fail "$socket"

property() { systemctl show "$1" --property="$2" --value; }
expect() {
  [[ $(property "$1" "$2") == "$3" ]] || fail "$1 $2"
}
broker=relayvault-qa.service
expect "$broker" ActiveState active
expect "$broker" User relayvault-qa
expect "$broker" RestrictAddressFamilies AF_UNIX
expect "$broker" NoNewPrivileges yes
expect "$broker" ProtectSystem strict
hidden=$(property "$broker" InaccessiblePaths)
for path in auth data/scopes/{work,personal} keys/{work,personal}.key;do
  [[ " $hidden " == *" $root/$path "* ]] || fail "$path"
done
if [[ -e /etc/systemd/system/relayvault-login.service ]]; then
  check_copy deploy/relayvault-login.service /etc/systemd/system/relayvault-login.service
  expect relayvault-login.service User relayvault-login
  expect relayvault-login.service ActiveState active
  expect relayvault-login.service NoNewPrivileges yes
  expect relayvault-login.service ProtectHome yes
  expect relayvault-login.service ProtectSystem strict
  [[ ! -r /etc/relayvault-login/t3.rvtoken && ! -w /etc/relayvault-login ]] || fail "credential visible"
  [[ ! -e "$HOME/.config/relayvault/t3-vps.rvtoken" ]] || fail "legacy credential remains"
  [[ -S /run/relayvault-login/login.sock && -w /run/relayvault-login/login.sock && ! -w /run/relayvault-login ]] || fail "login socket"
fi
printf 'Pilot files, caller permissions and systemd settings match %s\n' "$revision"
