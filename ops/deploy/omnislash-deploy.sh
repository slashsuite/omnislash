#!/bin/bash
# OnFailure delivers the alert even when the failed release was safely replaced.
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
tmp=$(mktemp -d "$state/.deploy.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT

# Reserve the last eight minutes for recovery and leave systemd cleanup margin.
deadline=720
bounded() {
  local limit=$1 remaining=$((deadline - SECONDS - 6))
  shift
  if (( remaining <= 0 )); then log "deploy budget exhausted"; return 1; fi
  if (( limit > remaining )); then limit=$remaining; fi
  timeout -k 5 "$limit" "$@"
}

record() {
  local at=$3 delay
  for delay in 0 10 20 40; do
    bounded 45 sleep "$delay" || break
    if bounded 60 ob deploy record --target "$TARGET" --host "$host" --unit "$api" \
        --sha "$2" --result "$1" --at "$at" >"$tmp/receipt"; then
      if grep -q "^recorded $1 " "$tmp/receipt"; then return 0; fi
      break
    fi
  done
  log "deploy record failed or superseded ($1)"
  return 1
}

refuse() {
  outcome=refused
  [[ $1 != pin ]] || outcome=stale
  [[ $1 != conflict ]] || outcome=conflict
  if [[ $restoration == checkout ]]; then restoration=failed; outcome=setup-error; fi
  candidate[1]=$(now)
  log "deploy refused ($1)"
  record refused "$serving" "${candidate[1]}" || true
  exit "${2:-1}"
}

restart() { bounded 90 sudo -n /usr/bin/systemctl restart "$api" "$web"; }
build() { BUILD_COMMIT="$1" bounded 240 bun run --cwd apps/ob-dashboard build; }

rollback() {
  deadline=1185
  restoration=checkout
  outcome=setup-error
  log "deploy failed ($1), restoring checkout"
  if ! bounded 20 git reset --keep "$previous" || ! bounded 180 bun install --frozen-lockfile; then
    refuse "checkout recovery failed"
  fi
  if [[ $1 == build ]]; then
    if ! build "$previous" || ! restart; then refuse "dashboard recovery failed"; fi
  fi
  recovery[1]=$(now)
  record rolled-back "$serving" "${recovery[1]}" || true
  exit 1
}

backup() {
  # Keep the connection URL out of process arguments and shell expansions.
  bounded 180 python3 - "$state/pre-migrate" "$target_sha" <<'PY'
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

check_build() {
  bounded 12 curl -qfsS --max-time 10 --resolve "$resolve" "$origin/" -o "$tmp/page" &&
    bounded 10 bun -e 'import {checkBuild} from "./apps/ob-dashboard/smoke/runner.ts";
      await checkBuild(new Response(Bun.file(process.argv[1])), process.argv[2])' "$tmp/page" "$1"
}

served() {
  local end=$((SECONDS + 60)) attempts=12
  until check_build "$1"; do
    (( --attempts > 0 && SECONDS < end && SECONDS + 12 < deadline )) || return 1
    sleep 5
  done
}

clean() {
  local changes extras
  [[ $(bounded 10 git branch --show-current) == main ]] &&
    changes=$(bounded 15 git status --porcelain -uno) &&
    extras=$(bounded 10 git ls-files --others --exclude-standard -- apps platform domains .moon ops) &&
    [[ -z $changes$extras ]]
}

compatible() {
  local path
  for path in apps/cli/src/db/pg apps/cli/src/db/store.ts ops/deploy/migrate.ts .bun-version bun.lock; do
    bounded 5 git cat-file -e "$previous:$path" || return 1
  done
  bounded 10 git diff --quiet "$previous" "$target_sha" -- apps/cli/src/db/pg apps/cli/src/db/store.ts \
    ops/deploy/migrate.ts .bun-version bun.lock &&
    [[ $(bounded 5 bun --version) == "$have" ]]
}

# Status joins smoke by target and SHA. Bind it to this host and this deployment too.
status_matches() {
  bounded 15 ob deploy status --json >"$tmp/status" &&
    jq -es --arg target "$TARGET" --arg host "$host" --arg unit "$api" --arg sha "$1" \
      --arg decision "$2" --arg now "$(now)" '
      def stamp: type == "string" and length == 24 and test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$") and
        (.[0:19] + "Z" | . == (fromdateiso8601 | todateiso8601));
      length == 1 and (.[0] | type == "array" and
        (map(select(.target == $target)) | length == 1 and (.[0] |
          .host == $host and .unit == $unit and .sha == $sha and
          if $decision != "" then .result == "ok" and .at == $decision
          else (.result == "ok" or .result == "rolled-back") and
            .smoke.verified == true and .smoke.result == "pass" and .smoke.failed_step == null and
            (.at | stamp) and (.smoke.at | stamp) and .at <= .smoke.at and .smoke.at <= $now end)))' "$tmp/status"
}

mark() {
  printf '%s\n' "$1" >"$tmp/sha" && mv -T "$tmp/sha" "$marker"
}

# Recompute the runner verdict before trusting a failure. Never forward free text.
validate() {
  bounded 5 python3 - "$@" <<'PY'
import datetime, json, os, stat, sys
path, sha, host, start, end, rc = sys.argv[1:]
def require(condition):
    if not condition:
        sys.exit(1)

def unique(pairs):
    require(len(dict(pairs)) == len(pairs))
    return dict(pairs)

with open(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as file:
    info = os.fstat(file.fileno())
    require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600 and info.st_uid == os.getuid())
    raw = file.read(16385)
    require(len(raw) <= 16384)
    data = json.loads(raw, object_pairs_hook=unique, parse_constant=lambda _: sys.exit(1))
require(data["revision"] == sha and data["origin_host"] == host)
for stamp in (data["started_at"], data["finished_at"]):
    require(datetime.datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%S.%fZ").isoformat(timespec="milliseconds")+"Z" == stamp)
require(start <= data["started_at"] <= data["finished_at"] <= end)
step = data["failed_step"]
if rc == "1" and data["result"] == "error":
    if step not in ("Sign-in disabled", "session", "cleanup", "trace", "bombadil", "build", "preflight", "store", "lock", "domain", "binary"):
        step = "evidence"
else:
    names = "testHome form save intake projects scoping gate testSteering".split()
    steps = data["steps"]
    require(type(steps) is list and [s["name"] for s in steps] == names)
    missing = None
    reached = 0
    for s in steps:
        require(type(s["reached"]) is bool and type(s["completed"]) is bool)
        require(not s["completed"] or s["reached"])
        require(not missing or not s["reached"])
        reached += s["reached"]
        if not s["completed"] and not missing:
            missing = s["name"]
    require(type(data["states"]) is int and data["states"] >= max(1, reached))
    code = data["bombadil_exit"]
    require(type(code) is int and code in (0, 2))
    require(type(data["violations"]) is list)
    violations = [v["name"] for v in data["violations"]]
    allowed = "jasperHydrates stayedSignedIn noHttpErrorCodes noUncaughtExceptions noUnhandledPromiseRejections noConsoleErrors markerPersists unexpectedAction unknown".split()
    require(len(set(violations)) == len(violations) and all(v in allowed for v in violations))
    expected = violations[0] if violations else missing or ("property" if code == 2 else None)
    require(step == expected and (rc, data["result"]) == (("2", "fail") if expected else ("0", "pass")))
print(json.dumps({k:data[k] for k in ("revision","started_at","finished_at","result")} | {"step":step}))
PY
}

smoke() {
  local phase=$1 sha=$2 report=$tmp/$1.json summary=$tmp/$1-summary start rc=0 step
  local -a step_args=()
  local -n evidence=$phase
  result=error
  evidence[2]=missing
  start=$(now) || return 1
  if (( SECONDS + 170 > deadline )); then
    log "$phase Jasper smoke insufficient budget"
    return 1
  fi
  timeout -k 25 110 bun apps/ob-dashboard/smoke/run.ts --test-journey --origin "$origin" \
    --expect-sha "$sha" --time-limit 1m --report "$report" || rc=$?
  if validate "$report" "$sha" "${origin#https://}" "$start" "$(now)" "$rc" >"$summary"; then
    step=$(jq -r '.step // empty' "$summary") || return 1
    result=$(jq -r .result "$summary") || return 1
    evidence[2]=$result
    evidence[4]=$(jq -r .started_at "$summary") || return 1
    evidence[5]=$(jq -r .finished_at "$summary") || return 1
  else
    step=evidence
    jq -n --arg revision "$sha" --arg started_at "$start" --arg finished_at "$(now)" \
      '{revision:$revision,started_at:$started_at,finished_at:$finished_at,result:"error"}' >"$summary" || return 1
  fi
  log "$phase Jasper smoke $result${step:+ ($step)}"
  if [[ -n $step ]]; then step_args=(--step "$step"); fi
  evidence[3]=failed
  if ! bounded 20 ob deploy smoke record --target "$TARGET" --sha "$sha" --result "$result" \
      --report-file "$summary" --at "$start" "${step_args[@]}" >"$tmp/receipt" ||
      ! grep -q "^recorded smoke $result " "$tmp/receipt"; then
    log "$phase Jasper smoke recording failed"
    return 1
  fi
  evidence[3]=recorded
  [[ $result == pass ]]
}

recover() {
  deadline=1185
  restoration=unsafe
  (( eligible )) || { log "manual recovery required: no compatible verified revision"; return 1; }
  status_matches "$target_sha" "$decision" && compatible && check_build "$target_sha" && clean &&
    [[ $(bounded 10 git rev-parse HEAD) == "$target_sha" && $(bounded 10 git rev-parse origin/main) == "$target_sha" &&
       ! -e $request && ! -L $request && ! -L $marker && $(cat "$marker") == "$target_sha" &&
       $state/deploy.lock -ef /proc/self/fd/9 ]] || { log "recovery ownership or compatibility changed"; return 1; }
  (( SECONDS + 240 < deadline )) || { log "insufficient recovery budget"; return 1; }
  log "restoring verified revision $previous"
  restoration=failed
  bounded 20 git reset --keep "$previous" &&
    bounded 100 bun install --frozen-lockfile && build "$previous" || return 1
  verified=""
  restart || return 1
  recovery[0]=failed
  served "$previous" || return 1
  recovery[0]=pass
  verified=$previous
  mark "$previous" || return 1
  recovery[1]=$(now) || return 1
  record rolled-back "$previous" "${recovery[1]}" && smoke recovery "$previous"
}

# Parse before unlinking. Invalid or unsafe input stays available for reconciliation.
read_request() {
  bounded 5 python3 - "$request" "$state" <<'PY'
import json, os, re, stat, sys
path, state = sys.argv[1:]
parent, name = os.path.split(path)
directory_fd = os.open(parent or ".", os.O_DIRECTORY | os.O_NOFOLLOW)
if not name: sys.exit(1)
try:
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
except FileNotFoundError:
    print("absent")
    sys.exit()
with open(fd, "rb") as f:
    info = os.fstat(f.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1: sys.exit(1)
    raw = f.read(513)
if re.fullmatch(rb"(?:[0-9a-f]{7,40})?\n?", raw):
    print(raw.decode().strip())
    sys.exit()
if (len(raw) > 512 or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600
        or os.path.realpath(state) != state or not re.fullmatch("[0-9a-f]{32}", os.environ["INVOCATION_ID"])):
    sys.exit(1)
pairs = json.loads(raw.decode(), object_pairs_hook=list)
data = dict(pairs)
if (not raw.lstrip().startswith(b"{") or len(pairs) != 3 or set(data) != {"version","requestId","sha"}
        or type(data["version"]) != int or data["version"] != 1
        or not re.fullmatch("[0-9a-f]{40}", data["sha"])
        or not re.fullmatch("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", data["requestId"])):
    sys.exit(1)
# An interrupted directory sync can leave a visible result. Never execute it again.
directory = os.path.join(state, "deploy-results")
try:
    info = os.lstat(directory)
except FileNotFoundError:
    pass
else:
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        sys.exit(1)
    try:
        os.lstat(os.path.join(directory, data["requestId"] + ".json"))
    except FileNotFoundError:
        pass
    else:
        sys.exit(1)
print(data["sha"], data["requestId"])
PY
}

# Keep only decisions and validated journey fields. The transient CLI output is never evidence.
publish() {
  timeout -k 1 5 python3 - "$state" "$request_id" "$requested" "${target_sha:-}" "$verified" \
    "$began" "$(now)" "$1" "$outcome" "$restoration" "$previous" \
    "${candidate[@]}" "${recovery[@]}" <<'PY'
import datetime, json, os, re, stat, sys, tempfile
(state, request, pin, resolved, serving, start, end, code, outcome, restoration, previous, *fields) = sys.argv[1:]
def stamp(value):
    if not value: return None
    if datetime.datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ").isoformat(timespec="milliseconds")+"Z" != value:
        sys.exit(1)
    return value

def phase(sha, build, decision, journey, recording, began, ended):
    return dict(sha=sha or None, build=build or None, decisionAt=stamp(decision), journey=journey or None,
                recording=recording or None, startedAt=stamp(began), finishedAt=stamp(ended))

for sha in (pin, resolved, serving, previous):
    if sha and not re.fullmatch("[0-9a-f]{40}", sha): sys.exit(1)
result = dict(version=1, requestId=request, invocationId=os.environ["INVOCATION_ID"],
              requestedSha=pin, resolvedSha=resolved or None, servingSha=serving or None,
              target="omnislash", unit="omnislash-deploy.service", startedAt=stamp(start), finishedAt=stamp(end),
              exit=int(code), outcome=outcome, candidate=phase(resolved, *fields[:6]),
              recovery=dict(outcome=restoration, **phase(previous if restoration != "none" else "", *fields[6:])))
directory = os.path.join(state, "deploy-results")
os.makedirs(directory, mode=0o700, exist_ok=True)
info = os.lstat(directory)
if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
    sys.exit(1)
with tempfile.NamedTemporaryFile(dir=directory, mode="w") as file:
    os.fchmod(file.fileno(), 0o600)
    json.dump(result, file)
    file.flush()
    os.fsync(file.fileno())
    os.link(file.name, os.path.join(directory, request + ".json"))
for path in (directory, state):
    os.fsync(os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW))
PY
}

finish() {
  local code=$?
  trap - EXIT
  # Bash can run EXIT with the last command's status during signal delivery.
  case "$code:$outcome" in
    0:pass|3:stale) ;;
    *) code=1 ;;
  esac
  if publish "$code"; then
    log "deploy-complete request=$request_id exit=$code" || code=1
  else
    log "deployment receipt unavailable"
    code=1
  fi
  rm -rf -- "$tmp"
  exit "$code"
}

exec 9>>"$state/deploy.lock"
flock -n 9 || { log "deploy refused (busy)"; exit 1; }
previous=$(bounded 10 git rev-parse HEAD)
[[ $previous =~ ^[0-9a-f]{40}$ ]] || exit 1
marker=$state/deploy-served-sha
serving=$(cat "$marker" || true)
[[ $serving =~ ^[0-9a-f]{40}$ ]] || serving=""
marked=$serving
serving=${serving:-$previous}
pin=${OMNISLASH_DEPLOY_SHA:-}
request=${OMNISLASH_DEPLOY_REQUEST_FILE:-$state/deploy-request}
request_id="" verified="" target_sha="" outcome=setup-error restoration=none
# build, deployment decision, journey, smoke recording, journey start and finish
candidate=("" "" "" "" "" "")
recovery=("" "" "" "" "" "")
parsed=$(read_request) || { log "invalid deployment request"; exit 1; }
if [[ $parsed != absent ]]; then
  read -r requested request_id <<<"$parsed"
  if [[ -n $request_id ]]; then
    [[ $TARGET == omnislash ]] || exit 1
    began=""
    trap 'trap - EXIT; rm -rf -- "$tmp"; exit 1' HUP INT QUIT TERM
    trap finish EXIT
    began=$(now)
  fi
  rm "$request" || refuse request
  if [[ -n $pin && -n $requested && $pin != "$requested" ]]; then refuse conflict; fi
  pin=${pin:-$requested}
fi
clean || refuse dirty
GIT_TERMINAL_PROMPT=0 bounded 60 git fetch --prune origin main || refuse fetch
resolved=$(bounded 10 git rev-parse origin/main) || refuse revision
[[ $resolved =~ ^[0-9a-f]{40}$ ]] || refuse revision
target_sha=$resolved
if [[ -n $pin && ( ! $pin =~ ^[0-9a-f]{7,40}$ || $target_sha != "$pin"* ) ]]; then
  refuse pin 3
fi
floor=$(bounded 10 git show "$target_sha:.bun-version") || refuse version
have=$(bounded 5 bun --version) || refuse version
[[ $floor =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $have =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || refuse version
printf '%s\n' "$floor" "${have%%[-+]*}" | sort -VC || refuse version

eligible=0
if [[ $previous == "$target_sha" && $marked == "$target_sha" ]] &&
    bounded 10 systemctl is-active --quiet "$api" && bounded 10 systemctl is-active --quiet "$web"; then
  decision=$(now)
  if [[ -n $request_id ]]; then
    candidate[0]=failed
    served "$target_sha" || refuse serving
    candidate[0]=pass
    verified=$target_sha
  fi
else
  bounded 10 git merge-base --is-ancestor "$previous" "$target_sha" || refuse history
  if [[ $TARGET == omnislash && $previous != "$target_sha" && $previous == "$marked" && ! -L $marker ]] &&
      compatible && status_matches "$previous" "" && check_build "$previous"; then
    eligible=1
  fi
  bounded 30 git merge --ff-only "$target_sha" || refuse history
  bounded 180 bun install --frozen-lockfile || rollback dependencies
  backup || rollback backup
  bounded 120 bun ops/deploy/migrate.ts || rollback migration
  bounded 20 ob --help || rollback cli
  bounded 20 ob deploy status || rollback cli
  build "$target_sha" || rollback build
  decision=$(now)
  restart || refuse restart
  candidate[0]=failed
  served "$target_sha" || refuse serving
  candidate[0]=pass
  verified=$target_sha
  mark "$target_sha" || refuse marker
fi
candidate[1]=$decision
record ok "$target_sha" "$decision"
log "deployed $target_sha"
outcome=unverified
if smoke candidate "$target_sha"; then outcome=pass; exit 0; fi
if [[ $result == fail ]]; then
  outcome=failed
  if recover; then restoration=verified; log "recovery verified, original deployment failed"
  else log "recovery unverified, operator intervention required"; fi
else
  log "deployment unverified, investigate smoke"
fi
exit 1
