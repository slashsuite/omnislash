# Linux host jobs

After the CLI cutover, use the [service prerequisites](../services/README.md)
including the local shim, api.env, API preflight, TLS, consent pages, token,
PostgreSQL URL and master key. Use systemd 240 or newer and util-linux logger.
Keep the service home local to this database with no remote routing. Supply
plugins, accounts, sessions, bridge binary and paired store separately. Leave
each unconfigured integration disabled, including both WhatsApp units when
unpaired. A missing site file fails startup. A missing plugin may fail the
command or leave its data stale. Never enable the whole set by wildcard.

The public CLI currently has no top-level `ob doctor`. Leave its daily timer
disabled. The service skips unless the operator creates the root-owned marker
`/etc/omnislash/doctor.enabled` after verifying a site-provided `ob doctor`
through the service shim. Remove the marker when withdrawing that command.
The client-side T3 check is unrelated.

## Prepare without activating

From the checkout run `stage=$(mktemp -d)` then
`DESTDIR="$stage" ops/jobs/install.sh`. Use a private disposable directory.
Inspect `find "$stage" -type f` and save the inventory and checksums.
Repeat with identical inputs or discard the directory to remove the package.
The installer only stages files. It never registers units or reads site inputs.
During an authorized maintenance window compare every destination first,
stop on unmanaged files or drop-ins and save the previous package. Copy only
the listed files as root with their staged modes, then reload systemd.

Calendar times use host local time. Monthly backup runs on day one at 03:15,
doctor at 06:00 daily, tunnel check at 07:30, credential check at 07:45 and
alerts at 08:00. Snapshot and main CI run hourly. Gmail runs every five
minutes, calendar every fifteen and WhatsApp every minute. A persistent
timer can fire immediately after downtime, including notification jobs. Certbot retains renewal ownership.

## Switch one writer at a time

1. Inventory system and user timers, cron, bridge listeners and other hosts.
   Record prior enablement and the last successful result per command.
   Disable and stop the old trigger first. Wait for its service to finish,
   stop any old bridge and verify zero writers on all hosts.
2. Once authorized, start the paired bridge before its consumer. Check
   `ob whatsapp bridge status` for authenticated health. Run each selected
   service once before enabling its matching timer. Alerts and CI can notify.
   Check `systemctl list-timers --all`, service status and the old inventory
   again. Require exactly one schedule per command and one bridge listener.
3. Compare `ob jobs` where recorded and the service's last successful exit
   with the last due time plus normal runtime. Verify the actual snapshot,
   private release, sync cursor or latest ingested record independently.
   Investigate a missed interval, future timestamp or unchanged cursor with
   known new input even after a clean exit. A timer firing proves no write.
4. Inspect `journalctl -t omnislash-jobs` and unit Result and ExecMainStatus.
   Job streams are suppressed. The CLI keeps its own recording and exit code.
   Use `systemctl show -p Result -p ExecMainStatus` with the service name.
   Run `/usr/local/lib/omnislash/preflight.sh api` as the service account
   in the checkout with the same systemd environment to identify missing
   fields. Never source api.env or paste private values into a shell.
   Fix site inputs or provider access, retry the service and verify freshness.
   A success after failure clears its marker in /var/lib/omnislash-jobs.
   Bridge restart indicates process launch only. Verify authentication again.
   Check logger and state directory access if the journal is silent.

For rollback disable and stop the new timers first, drain their services,
then stop and disable the new bridge. Confirm zero writers. Remove only
unchanged inventoried files, restore previous files, reload systemd and
restore only previously active producers, bridge before sync. Recheck single
ownership and freshness. Keep site data, markers and archives intact.

## Backup evidence

Require an independent private release repository in `backup_repo`. Verify
ownership, privacy and access before scheduling. The CLI refuses public
uploads. Preserve its 12-month retention and the hourly snapshot policy
(24 recent, 14 daily, subject to disk limits). Never delete legacy archives.
Record the release tag, checksum and a real isolated restore with database
checks before accepting the migration. Collect separate ToggleSlash evidence
for its own destination, artifact, restore and checks. Neither that proof nor
live activation or restore is covered by the disposable tests.
