#!/bin/bash
set -euo pipefail
umask 077
# Only fixed diagnostics go to the journal. Child output can include credentials.
exec 3>&2 >/dev/null 2>&1
log() { printf '%s\n' "$*" >&3; }
now() { date -u +%FT%T.%3NZ; }
# The store prefers a URL override to the file used by pg_dump. Fail before any DB access.
if [[ -n ${OMNISLASH_PG_URL:-} ]]; then
  log "deploy refused: unset OMNISLASH_PG_URL and use OMNISLASH_PG_URL_FILE"
  exit 1
fi
# Bun loads checkout dotenv files after this guard. Pin the empty override for all children.
export OMNISLASH_PG_URL=""
cd "${OMNISLASH_DIR:?}"
state=${OMNISLASH_DEPLOY_STATE_DIR:-/var/lib/omnislash}
TARGET=${OMNISLASH_DEPLOY_TARGET:-omnislash}
host=${OMNISLASH_DEPLOY_HOST:?}
origin=${OMNISLASH_DEPLOY_ORIGIN:?}
resolve=${OMNISLASH_DEPLOY_RESOLVE:?}
api=omnislash-api.service
web=omnislash-ob-web.service
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

record() {
  local at=$3 delay
  for delay in 0 10 20 40; do
    sleep "$delay"
    if timeout -k 5 60 ob deploy record --target "$TARGET" --host "$host" --unit "$api" \
        --sha "$2" --result "$1" --at "$at" >"$tmp/receipt"; then
      if grep -q "^recorded $1 " "$tmp/receipt"; then return 0; fi
      break
    fi
  done
  log "deploy record failed or superseded ($1)"
  return 1
}

refuse() {
  log "deploy refused ($1)"
  record refused "$serving" "$(now)" || true
  exit "${2:-1}"
}

restart() { sudo -n /usr/bin/systemctl restart "$api" "$web"; }
build() { BUILD_COMMIT="$1" bun run --cwd apps/ob-dashboard build; }

rollback() {
  log "deploy failed ($1), restoring checkout"
  if ! git reset --hard "$previous" || ! bun install --frozen-lockfile; then
    refuse "checkout recovery failed"
  fi
  if [[ $1 == build ]]; then
    if ! build "$previous" || ! restart; then refuse "dashboard recovery failed"; fi
  fi
  record rolled-back "$serving" "$(now)" || true
  exit 1
}

backup() {
  # Keep the connection URL out of process arguments and shell expansions.
  python3 - "$state/pre-migrate" "$target_sha" <<'PY'
import os, pathlib, subprocess, sys, tempfile, urllib.parse
directory = pathlib.Path(sys.argv[1])
directory.mkdir(mode=0o700, exist_ok=True)
url = urllib.parse.urlsplit(pathlib.Path(os.environ["OMNISLASH_PG_URL_FILE"]).read_text().strip())
if url.scheme not in ("postgres", "postgresql") or not url.hostname or not url.path[1:]:
    sys.exit(1)
decode = urllib.parse.unquote
env = dict(os.environ, PGHOST=url.hostname, PGPORT=str(url.port or 5432),
           PGUSER=decode(url.username or ""), PGPASSWORD=decode(url.password or ""), PGDATABASE=decode(url.path[1:]))
for key, value in urllib.parse.parse_qsl(url.query):
    if key != "sslmode": sys.exit(1)
    env["PGSSLMODE"] = value
with tempfile.NamedTemporaryFile(dir=directory) as dump:
    subprocess.run(["pg_dump", "--format=custom", "--no-password"], env=env, stdout=dump, check=True)
    if not dump.tell(): sys.exit(1)
    os.link(dump.name, directory / ("omnislash-pre-migrate-" + sys.argv[2][:8] + "-" + pathlib.Path(dump.name).name + ".dump"))
for old in sorted(directory.glob("omnislash-pre-migrate-*.dump"), key=lambda p:p.stat().st_mtime_ns, reverse=True)[3:]:
    old.unlink()
PY
}

served() {
  local end=$((SECONDS + 60))
  until curl -qfsS --max-time 10 --resolve "$resolve" "$origin/" -o "$tmp/page" &&
    bun -e 'import {checkBuild} from "./apps/ob-dashboard/smoke/runner.ts";
      await checkBuild(new Response(Bun.file(process.argv[1])), process.argv[2])' "$tmp/page" "$target_sha"; do
    (( SECONDS < end )) || return 1
    sleep 5
  done
}

smoke() {
  local report=$tmp/journey.json start rc=0 result=error step=""
  local -a step_args=()
  start=$(now) || return 1
  # Leave time for session revocation, then force the whole process group down.
  if (( SECONDS < 1020 )); then
    timeout -k 25 110 bun apps/ob-dashboard/smoke/run.ts --test-journey --origin "$origin" \
      --expect-sha "$target_sha" --time-limit 1m --report "$report" || rc=$?
  else
    rc=124
  fi
  if [[ -f $report && ! -L $report && $(stat -c %a "$report") == 600 && $(stat -c %s "$report") -le 16384 ]] &&
    jq -es --arg sha "$target_sha" --arg host "${origin#https://}" --arg start "$start" --arg end "$(now)" --argjson rc "$rc" '
      select(length == 1) | .[0] |
      select(.revision == $sha and .origin_host == $host and
        ([.started_at,.finished_at] | all(test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$"))) and
        $start <= .started_at and .started_at <= .finished_at and .finished_at <= $end and
        ((.result == "error" and $rc == 1) or (.result == "fail" and $rc == 2) or
         (.result == "pass" and $rc == 0 and .failed_step == null and .bombadil_exit == 0 and
          (.states | type == "number" and . >= 8) and .violations == [] and
          [.steps[].name] == ["testHome","form","save","intake","projects","scoping","gate","testSteering"] and
          all(.steps[]; .reached == true and .completed == true)))) |
      {revision,started_at,finished_at,result}' "$report" >"$tmp/validated"; then
    result=$(jq -r .result "$tmp/validated") || return 1
    if [[ $result != pass ]]; then
      step=$(jq -r '.failed_step | strings | select(test("\\A[A-Za-z][A-Za-z -]{0,39}\\z"))' "$report") || return 1
    fi
  else
    step=evidence
    log "Jasper smoke unavailable or invalid evidence"
    jq -n --arg revision "$target_sha" --arg started_at "$start" --arg finished_at "$(now)" \
      '{revision:$revision,started_at:$started_at,finished_at:$finished_at,result:"error"}' >"$tmp/validated" || return 1
  fi
  if [[ -n $step ]]; then step_args=(--step "$step"); fi
  timeout -k 5 20 ob deploy smoke record --target "$TARGET" --sha "$target_sha" --result "$result" \
    --report-file "$tmp/validated" --at "$start" "${step_args[@]}" >"$tmp/receipt" &&
    grep -q "^recorded smoke $result " "$tmp/receipt" || return 1
  log "Jasper smoke $result${step:+ ($step)}"
}

exec 9>>"$state/deploy.lock"
locked=1
flock -n 9 || locked=0
previous=$(git rev-parse HEAD)
marker=$state/deploy-served-sha
serving=$(cat "$marker" || true)
[[ $serving =~ ^[0-9a-f]{40}$ ]] || serving=""
marked=$serving
serving=${serving:-$previous}
(( locked )) || refuse busy
pin=${OMNISLASH_DEPLOY_SHA:-}
request=${OMNISLASH_DEPLOY_REQUEST_FILE:-$state/deploy-request}
if [[ -f $request ]]; then
  requested=$(cat "$request") || refuse request
  rm "$request" || refuse request
  pin=${pin:-$requested}
fi
[[ $(git branch --show-current) == main ]] || refuse branch
changes=$(git status --porcelain -uno) || refuse status
extras=$(git ls-files --others --exclude-standard -- apps platform domains .moon ops) || refuse status
[[ -z $changes$extras ]] || refuse dirty
GIT_TERMINAL_PROMPT=0 git fetch --prune origin main || refuse fetch
target_sha=$(git rev-parse origin/main) || refuse revision
if [[ -n $pin && ( ! $pin =~ ^[0-9a-f]{7,40}$ || $target_sha != "$pin"* ) ]]; then
  refuse pin 3
fi
floor=$(git show "$target_sha:.bun-version") || refuse version
have=$(bun --version) || refuse version
[[ $floor =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $have =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || refuse version
printf '%s\n' "$floor" "${have%%[-+]*}" | sort -VC || refuse version

if [[ $previous == "$target_sha" && $marked == "$target_sha" ]] &&
    systemctl is-active --quiet "$api" && systemctl is-active --quiet "$web"; then
  decision=$(now)
else
  git merge-base --is-ancestor "$previous" "$target_sha" || refuse history
  git merge --ff-only "$target_sha" || refuse history
  bun install --frozen-lockfile || rollback dependencies
  backup || rollback backup
  bun ops/deploy/migrate.ts || rollback migration
  ob --help || rollback cli
  ob deploy status || rollback cli
  build "$target_sha" || rollback build
  decision=$(now)
  restart || refuse restart
  served || refuse serving
  printf '%s\n' "$target_sha" >"$tmp/sha" || refuse marker
  mv "$tmp/sha" "$marker" || refuse marker
fi
record ok "$target_sha" "$decision"
log "deployed $target_sha"
smoke || log "Jasper smoke recording failed, deployment remains successful"
