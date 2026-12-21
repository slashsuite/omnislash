#!/bin/bash
# The CLI exit is the signal to systemd. Ignored post-hook exits cannot replace it.
set -euo pipefail
umask 022
[[ ${DESTDIR:-} == /* && -d $DESTDIR ]] || { echo 'Provide an absolute staging directory' >&2; exit 1; }
root=$(realpath -e -- "$DESTDIR")
[[ $root != / && ! $root -ef / ]] || exit 1
for dir in etc etc/systemd etc/systemd/system usr usr/local usr/local/lib usr/local/lib/omnislash; do
  [[ ! -L $root/$dir ]] || { echo 'Refusing staging symlink' >&2; exit 1; }
done
tmp=$(mktemp -d "$root/.jobs.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
units=etc/systemd/system
helper=usr/local/lib/omnislash/job-report
mkdir -p "$tmp/$units" "$tmp/${helper%/*}"
ids=()
job() {
  local id=$1 schedule=$2 command=$3 type=oneshot
  local condition=
  if [[ $id == doctor ]]; then
    condition=ConditionPathExists=/etc/omnislash/doctor.enabled
  fi
  ids+=("$id")
  if [[ $schedule == bridge ]]; then
    type=exec
  else
    cat > "$tmp/$units/omnislash-$id.timer" <<UNIT
[Unit]
Description=Schedule OmniSlash $id

[Timer]
OnCalendar=$schedule
AccuracySec=1s
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  fi
  local service=$tmp/$units/omnislash-$id.service
  cat > "$service" <<UNIT
[Unit]
Description=OmniSlash $id
$condition
Wants=network-online.target
After=network-online.target

[Service]
Type=$type
User=omnislash
Group=omnislash
WorkingDirectory=/opt/omnislash
Environment=HOME=/home/omnislash
Environment=OMNISLASH_DIR=/opt/omnislash
Environment=OMNISLASH_STORE=postgres
Environment=OMNISLASH_PG_URL_FILE=/home/omnislash/.omnislash_pg_url
Environment=OMNISLASH_MASTER_KEY_FILE=/etc/omnislash/master.key
Environment=OMNISLASH_API_BIND=127.0.0.1 OMNISLASH_API_PORT=5050
Environment=OB_API_TOKEN_FILE=/home/omnislash/.ob_api_token
EnvironmentFile=/etc/omnislash/api.env
ExecStartPre=/usr/local/lib/omnislash/preflight.sh api
ExecStart=/usr/local/bin/ob $command
StateDirectory=omnislash-jobs
ExecStartPost=-/$helper recovered $id
ExecStopPost=-/$helper stopped $id
StandardOutput=null
StandardError=null
UNIT
  if [[ $schedule == bridge ]]; then
    cat >> "$service" <<UNIT
Restart=always
RestartSec=30s

[Install]
WantedBy=multi-user.target
UNIT
  fi
}

job backup '*-*-01 03:15:00' backup
job alerts '*-*-* 08:00:00' 'alerts --digest --notify'
job creds-check '*-*-* 07:45:00' 'creds check --all'
job ci-main hourly 'ci main --notify'
job tunnel-check '*-*-* 07:30:00' 'cloudflare tunnels'
job gmail-sync '*-*-* *:0/5:00' 'gmail sync'
job cal-sync '*-*-* *:0/15:00' 'cal sync'
job whatsapp-sync '*-*-* *:*:00' 'whatsapp sync'
job snapshot hourly 'db snapshot'
job doctor '*-*-* 06:00:00' doctor
job whatsapp-bridge bridge 'whatsapp bridge run'

{
  echo '#!/bin/bash'
  echo 'set -eu'
  (IFS='|'; echo "case \$2 in ${ids[*]}) ;; *) exit 2 ;; esac")
  cat <<'REPORT'
marker=$STATE_DIRECTORY/$2.failed
case $1 in
  stopped)
    [[ ${SERVICE_RESULT:-} != success ]] || exit 0
    logger -t omnislash-jobs -- "$2 failed; check unit status and site inputs"
    touch -- "$marker"
    ;;
  recovered)
    [[ -f $marker ]] || exit 0
    if [[ $2 == whatsapp-bridge ]]; then
      logger -t omnislash-jobs -- "whatsapp-bridge restarted; verify authentication"
    else
      logger -t omnislash-jobs -- "$2 recovered; verify data freshness"
    fi
    rm -- "$marker"
    ;;
  *) exit 2 ;;
esac
REPORT
} > "$tmp/$helper"
chmod 0755 "$tmp/$helper"

# Validate the whole package before copying any part of it.
cd "$tmp"
files=("$units"/* "$helper")
for file in "${files[@]}"; do
  dest=$root/$file
  if [[ -L $dest ]] || { [[ -e $dest ]] && { [[ ! -f $dest ]] || ! cmp -s "$file" "$dest" || [[ $(stat -c %a "$dest") != "$(stat -c %a "$file")" ]]; }; }; then
    echo "Conflicting $file" >&2
    exit 1
  fi
done
for file in "${files[@]}"; do
  [[ -e $root/$file ]] || install -D -m "$(stat -c %a "$file")" "$file" "$root/$file"
done
