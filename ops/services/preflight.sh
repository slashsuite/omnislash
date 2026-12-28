#!/bin/bash
set -euo pipefail

fail() { echo "OmniSlash preflight failed. Check $1" >&2; exit 1; }
file() {
  local path=$1
  [[ $path == /* && $path != *[[:space:]] && -f $path && -r $path && -s $path ]] || fail "$2"
}
private() {
  file "$1" "$2"
  [[ $(stat -Lc %a -- "$1" 2>/dev/null) == 600 ]] && grep -q '[^[:space:]]' -- "$1" 2>/dev/null || fail "$2"
}
port() {
  [[ $1 =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 )) || fail "$2"
}

[[ ! -v OMNISLASH_PG_URL ]] || fail OMNISLASH_PG_URL
[[ ${OMNISLASH_STORE:-} == postgres ]] || fail OMNISLASH_STORE
private "${OMNISLASH_PG_URL_FILE:-}" OMNISLASH_PG_URL_FILE
private "${OMNISLASH_MASTER_KEY_FILE:-}" OMNISLASH_MASTER_KEY_FILE
file "${OMNISLASH_WEB_TLS_CERT:-}" OMNISLASH_WEB_TLS_CERT
file "${OMNISLASH_WEB_TLS_KEY:-}" OMNISLASH_WEB_TLS_KEY

case ${1:-} in
  api)
    port "${OMNISLASH_API_PORT:-}" OMNISLASH_API_PORT
    [[ ${OMNISLASH_API_BIND:-} =~ [^[:space:]] ]] || fail OMNISLASH_API_BIND
    private "${OB_API_TOKEN_FILE:-}" OB_API_TOKEN_FILE
    [[ ${OMNISLASH_CONSENT_DIR:-} == /* ]] || fail OMNISLASH_CONSENT_DIR
    for page in about privacy terms; do
      file "$OMNISLASH_CONSENT_DIR/$page.html" OMNISLASH_CONSENT_DIR
    done
    ;;
  ob-web)
    port "${PORT:-}" PORT
    file "$PWD/apps/ob-dashboard/dist/server/server.js" 'dashboard server'
    file "$PWD/apps/ob-dashboard/dist/client/sw.js" 'dashboard client'
    ;;
  *) fail 'service name' ;;
esac
