#!/bin/bash
# The CLI exit is the signal to systemd. Reporting runs in separate units.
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
Wants=network-online.target
After=network-online.target
OnFailure=omnislash-host-failed@$id.service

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
Environment=OB_API_TOKEN_FILE=/home/omnislash/.ob_api_token
EnvironmentFile=/etc/omnislash/api.env
ExecStartPre=/usr/local/lib/omnislash/preflight.sh api
ExecStart=/usr/local/bin/ob $command
StandardOutput=null
StandardError=null
UNIT
  if [[ $schedule == bridge ]]; then
    cat >> "$service" <<UNIT
Restart=always
RestartSec=30s
StateDirectory=omnislash-jobs
ExecStartPost=-/$helper recovered $id

[Install]
WantedBy=multi-user.target
UNIT
  else
    printf '\n[Unit]\nOnSuccess=omnislash-host-recovered@%s.service\n' "$id" >> "$service"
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

for event in failed recovered; do
  cat > "$tmp/$units/omnislash-host-$event@.service" <<UNIT
[Unit]
Description=Report OmniSlash host job $event

[Service]
Type=oneshot
User=omnislash
Group=omnislash
StateDirectory=omnislash-jobs
ExecStart=/$helper $event %i
UNIT
done
{
  echo '#!/bin/bash'
  echo 'set -eu'
  (IFS='|'; echo "case \$2 in ${ids[*]}) ;; *) exit 2 ;; esac")
  cat <<'REPORT'
marker=$STATE_DIRECTORY/$2.failed
case $1 in
  failed)
    logger -t omnislash-jobs -- "$2 failed; check unit status and site inputs"
    touch -- "$marker"
    ;;
  recovered)
    [[ -f $marker ]] || exit 0
    logger -t omnislash-jobs -- "$2 recovered; verify data freshness"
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
