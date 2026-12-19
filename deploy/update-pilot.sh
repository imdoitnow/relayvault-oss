#!/usr/bin/env bash
# Code-only release of an existing pilot. Run from a reviewed, committed checkout.
set -euo pipefail
publish_pilot() {
  set -euo pipefail
  cd /srv/relayvault-pilot
  exec 9>.release.lock
  flock -n 9
  local root=$PWD stage web url file
  local -a app=(agent-login.js client-origin.js continuation.js scripts/ego.mjs web-login.js isolated.js scripts/browser-mcp.mjs extension/form.js {account,admin,service-access,audit,backup,broker,cli,credentials,mcp,persistent,remote,scope,vault}.js web/{app.js,index.html,style.css})
  local -a retired=({browser,browser-ipc,egress,live,network}.js deploy/check-egress.mjs)
  local -a obsolete=(relayvault-browser.socket relayvault-browser@.service relayvault-egress.socket relayvault-egress.service)
  local unit=/etc/systemd/system/relayvault-qa.service legacy=0
  web=$(docker ps -q --filter "volume=$root/app")
  [[ -n $web && $web != *$'\n'* ]]
  [[ $(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app"}}{{.Source}}{{end}}{{end}}' "$web") == "$root/app" ]]
  url=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$web" | sed -n 's/^VAULT_URL=//p')
  [[ $url =~ ^https://[a-zA-Z0-9.-]+/$ ]]
  stage=$(mktemp -d "$root/code-release.XXXXXXXX")
  cd "$stage"
  echo "Release directory $stage"
  tar --no-same-owner -xf -
  cmp package-lock.json ../app/package-lock.json
  cmp package.json ../app/package.json
  [[ -f $unit && ! -L $unit ]]
  if grep -q '^Requires=relayvault-browser.socket relayvault-egress.socket$' "$unit"; then
    legacy=1
    [[ -d ../browser-app && ! -L ../browser-app ]]
    for file in "${obsolete[@]}"; do [[ -f /etc/systemd/system/$file && ! -L /etc/systemd/system/$file ]]; done
  else
    cmp deploy/relayvault-qa.service "$unit"
  fi
  local login=/etc/systemd/system/relayvault-login.service
  if [[ -e $login ]]; then cmp deploy/relayvault-login.service "$login"; fi
  for file in "${app[@]}"; do
    [[ -f $file && ! -L $file ]]
    if [[ $file == *.js || $file == *.mjs ]]; then ../node --check "$file"; fi
  done
  local template=/etc/systemd/system/relayvault-runner@.service
  [[ ! -L $template && ! -L ../ipc/runner ]]
  [[ -z $(systemctl list-units 'relayvault-runner@*.service' --no-legend) ]]
  [[ ! -d /etc/relayvault/qa || -z $(find /etc/relayvault/qa -mindepth 1 -print -quit) ]]
  mkdir previous
  if [[ -e $template ]]; then cp -a "$template" previous/; fi
  local ipcMode
  ipcMode=$(stat -c %a ../ipc)
  save_file() {
    if [[ -f ../$1 ]]; then install -D -m644 "../$1" "previous/$1"
    elif [[ ! -e ../$1 && ! -L ../$1 ]]; then printf '%s\n' "$1" >>added
    else return 1
    fi
  }
  : >added
  for file in "${app[@]}"; do save_file "app/$file"; done
  save_file app/suite-runner.js
  cp -a "$unit" previous/
  if ((legacy)); then
    for file in "${retired[@]}"; do save_file "app/$file"; done
    for file in "${obsolete[@]}"; do cp -a "/etc/systemd/system/$file" previous/; done
  fi
  systemctl is-active --quiet relayvault-qa
  [[ -z $(systemctl list-units 'relayvault-browser@*.service' --state=running --no-legend) ]]
  restore_pilot() {
    trap - ERR
    echo "Restoring previous code" >&2
    systemctl stop relayvault-qa
    while IFS= read -r file; do rm -f -- "../$file"; done <"$stage/added"
    cp -a previous/app/. ../app/
    chmod "$ipcMode" ../ipc
    if [[ -f previous/relayvault-runner@.service ]]; then cp -a previous/relayvault-runner@.service "$template"; else rm -f "$template"; fi
    systemctl daemon-reload

    if ((legacy)); then
      if [[ -d previous/browser-app ]]; then mv previous/browser-app ../browser-app; fi
      cp -a previous/relayvault-* /etc/systemd/system/
      systemctl daemon-reload
      systemctl enable --now relayvault-browser.socket relayvault-egress.socket
      systemctl start relayvault-egress.service
    fi
    systemctl restart relayvault-qa
    if [[ -e $login ]]; then systemctl try-restart relayvault-login; fi
    docker restart -t 3 "$web"
  }
  trap 'restore_pilot; exit 1' ERR
  systemctl stop relayvault-qa
  if ((legacy)); then
    systemctl disable --now relayvault-browser.socket relayvault-egress.socket
    systemctl stop relayvault-egress.service
    mv ../browser-app previous/browser-app
    for file in "${retired[@]}"; do rm -f -- "../app/$file"; done
    for file in "${obsolete[@]}"; do rm -f -- "/etc/systemd/system/$file"; done
    install -m644 deploy/relayvault-qa.service "$unit"
    systemctl daemon-reload
  fi
  if ! getent group relayvault-runner >/dev/null; then groupadd --system relayvault-runner; fi
  install -d -o relayvault-qa -g relayvault-runner -m2750 ../ipc/runner
  chmod 2751 ../ipc
  rm -f -- "$template" ../app/suite-runner.js
  systemctl daemon-reload
  for file in "${app[@]}"; do install -D -m644 "$file" "../app/$file"; done
  systemctl restart relayvault-qa
  if [[ -e $login ]]; then systemctl try-restart relayvault-login; fi
  docker restart -t 3 "$web"
  for file in index.html app.js style.css; do
    local asset=$file
    if [[ $file == index.html ]]; then asset=""; fi
    curl --connect-timeout 5 --max-time 10 --retry 8 --retry-delay 2 --retry-all-errors -fsS "$url$asset" -o published
    cmp published "web/$file"
  done
  systemctl is-active relayvault-qa
  [[ -S ../ipc/runner/exec.sock && $(stat -c %G ../ipc/runner/exec.sock) == relayvault-runner && -S ../ipc/read.sock && -S ../data/scopes/qa/owner.sock ]]
  trap - ERR
}
[[ $# == 1 && $1 != -* ]] || { echo "Usage: bash deploy/update-pilot.sh root@host" >&2; exit 2; }
cd "$(git rev-parse --show-toplevel)"
git diff --exit-code HEAD -- deploy/update-pilot.sh
revision=$(git rev-parse --verify HEAD)
echo "Deploying $revision"
command_text=$(printf '%s\npublish_pilot\n' "$(declare -f publish_pilot)" | base64 | tr -d '\n')
ssh_args=(-T)
if [[ -n ${RELAY_SSH_CONTROL:-} ]]; then ssh_args+=(-S "$RELAY_SSH_CONTROL" -o BatchMode=yes); fi
git archive "$revision" package.json package-lock.json agent-login.js client-origin.js continuation.js scripts/ego.mjs web-login.js isolated.js scripts/browser-mcp.mjs extension/form.js {account,admin,service-access,audit,backup,broker,cli,credentials,mcp,persistent,remote,scope,vault}.js web/{app.js,index.html,style.css} deploy/relayvault-qa.service deploy/relayvault-login.service |
  ssh "${ssh_args[@]}" "$1" "bash -c \"\$(echo $command_text | base64 -d)\""
