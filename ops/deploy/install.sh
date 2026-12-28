#!/bin/bash
# Run from a reviewed release bundle, never from the service.
set -euo pipefail
cd "$(dirname "$0")"
root=${DESTDIR:-}
lib=$root/usr/local/lib/omnislash-deploy
shell=chrome-headless-shell-linux64
digest=62404d328d63a83b1c99116d53f3df17e51b9e7a2804edb9d7b99c829b63c06f
install -d -m 755 "$lib"
if [[ -n ${1:-} ]]; then
  # Operator supplies the complete, trusted extracted directory.
  src=$(realpath "$1")
  [[ $(uname -sm) == "Linux x86_64" && -x $src/chrome-headless-shell ]]
  printf '%s  %s\n' "$digest" "$src/chrome-headless-shell" | sha256sum -c -
  stage=$(mktemp -d "$lib/.shell.XXXXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  cp -R "$src" "$stage/$shell"
  chmod -R go-w,a+rX "$stage/$shell"
  if [[ -d $lib/$shell ]]; then mv "$lib/$shell" "$stage/old"; fi
  mv "$stage/$shell" "$lib/$shell"
fi
install -m 755 omnislash-deploy.sh "$lib/"
install -Dm644 omnislash-deploy.service "$root/etc/systemd/system/omnislash-deploy.service"
if [[ -z $root ]]; then
  systemctl daemon-reload
  : "${OMNISLASH_DEPLOY_ORIGIN:?set the same origin as deploy.env}"
  cd /opt/omnislash
  # shellcheck disable=SC2016
  runuser -u omnislash -- env HOME=/home/omnislash PATH="$lib/$shell:/usr/local/bin:/usr/bin:/bin" \
    bash -ec '
      name=$(bun -e '\''import {target} from "./apps/ob-dashboard/smoke/runner.ts";
        console.log(target(process.argv[1]).hostname)'\'' "$1")
      getent ahosts "$name" >/dev/null
      test "$(command -v chrome-headless-shell)" = "$2"
      printf "%s  %s\n" "$3" "$2" | sha256sum -c -
      grep -Fq "$3" apps/ob-dashboard/smoke/run.ts
      "$2" --version | grep -F 160.0.8195.19
      timeout -k 5 20 "$2" --dump-dom about:blank >/dev/null
    ' check "$OMNISLASH_DEPLOY_ORIGIN" "$lib/$shell/chrome-headless-shell" "$digest"
fi
