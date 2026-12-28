#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$(realpath -- "$0")")"
root=${DESTDIR:-}
if [[ -z $root || $(realpath -m -- "$root") == / ]]; then
  (( EUID == 0 )) || { echo 'Live installation requires root' >&2; exit 1; }
elif [[ $root != /* ]]; then
  echo 'DESTDIR must be absolute' >&2
  exit 1
fi
shim=$root/usr/local/bin/ob
if [[ -L $shim || ( -e $shim && ! -f $shim ) ]] || { [[ -f $shim ]] && ! cmp -s ob "$shim"; }; then
  echo 'Back up and move the existing ob shim first' >&2
  exit 1
fi
install -D -m 0755 ob "$shim"
install -D -m 0755 preflight.sh "$root/usr/local/lib/omnislash/preflight.sh"
for unit in omnislash-api.service omnislash-ob-web.service; do
  install -D -m 0644 "$unit" "$root/etc/systemd/system/$unit"
done
