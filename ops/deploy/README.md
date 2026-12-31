# Deploying OmniSlash

## Operator rollout on CT 143

Use a maintenance window. Wait for the existing job to finish and save the installed unit, script directory, environment and served marker for rollback. Replace the existing oneshot in place. Leave it disabled. Both API and manual starts consume the same request and lock under `/var/lib/omnislash`. The optional CI listener below starts requests through the API.

1. Check the existing Linux x64 host has Bash, Git, Bun at the target floor, the public `ob` CLI pointing at the local checkout, Python 3, jq, GNU coreutils, flock, curl, sudo, Postgres client tools and browser runtime libraries. The service account needs a writable main checkout at `/opt/omnislash`, read access to origin, private writable state and home, the existing master key and a mode 0600 Postgres URL file as specified in the unit. Leave `OMNISLASH_PG_URL` unset. The job refuses a URL override before any database access. Use a direct Postgres URL with an optional sslmode query. Keep the CLI in local Postgres mode. Check the existing API and dashboard units run under their trusted configuration. Keep the API deploy flag and existing sudo policy limited to the exact commands below for `omnislash` as root without a password.

   ```text
   /usr/bin/systemctl start --no-block omnislash-deploy.service
   /usr/bin/systemctl restart omnislash-api.service omnislash-ob-web.service
   ```

2. Set root-owned `/etc/omnislash/deploy.env` with `OMNISLASH_DEPLOY_HOST` (record label), `OMNISLASH_DEPLOY_ORIGIN` (exact HTTPS origin accepted by `target()` in the dashboard smoke runner, no trailing slash) and `OMNISLASH_DEPLOY_RESOLVE` (curl host:port:address for the serving check). Match the API's `OMNISLASH_DEPLOY_TARGET` if overriding `omnislash`. If the API sets `OMNISLASH_DEPLOY_REQUEST_FILE`, mirror its absolute path here. Keep the default for SSH kicks. Normal DNS and trusted TLS must work for the origin as the service user. Only the serving check uses the address override.
3. From a trusted release, extract Google's Chrome for Testing **160.0.8195.19** Linux x64 archive into a private staging directory. Keep all resources alongside the executable.

   ```sh
   curl -fSLO https://storage.googleapis.com/chrome-for-testing-public/160.0.8195.19/linux64/chrome-headless-shell-linux64.zip
   unzip chrome-headless-shell-linux64.zip
   ```

   As root, export the same `OMNISLASH_DEPLOY_ORIGIN` and run `bash ops/deploy/install.sh /absolute/path/to/chrome-headless-shell-linux64` from a reviewed release outside the writable checkout. The installer checks the executable digest before copying, reloads systemd and checks the runner allowlist, DNS, digest, version and sandboxed blank page as the service user. It never starts a deploy. A failed compatibility check leaves smoke unverified. Check user namespace support, libraries and DNS before retrying. Never disable the sandbox or substitute desktop Chrome. The runner verifies Bombadil in the service user's cache or downloads its pinned release. No user login, role change or personal session is needed.
4. Verify `systemctl cat omnislash-deploy.service` and existing failure/recovery notification units. After rollout, check one changed revision and one unchanged manual start with `ob deploy status --json` and `journalctl -u omnislash-deploy.service`. Expect the full serving SHA, result ok and a fresh verified pass each time. A stale pin records refusal and exits 3. A failed backup, migration or build restores the checkout. Restart or serving check failure requires inspection of both units and the served marker before retrying.

## Evidence and recovery

**Breaking change for operators.** Reinstall the reviewed job during a maintenance window. Keep automatic dispatch stopped until failed revisions are durably suppressed across retries, restarts and new CI attempts. Preserve listener intent and pending requests for investigation. The job itself provides no replay protection. A manual unpinned start also selects current main and can redeploy the failed revision.

The deploy row records which revision was served. Only a fresh, recorded Jasper pass completes the unit successfully after deployment. A stale pin still exits 3. Every failed or unverified journey exits 1 and triggers the existing failure notification, even after verified recovery. Inspect both candidate and recovery entries in the journal. Missing, inconsistent, stale, oversized, non-private or timed-out reports, runner errors and failed pass writes require investigation. They leave the checkout in place. Check private runner state after forced termination and use dashboard smoke cleanup for an outstanding synthetic run.

The job reserves the final eight minutes of the 20-minute unit for recovery. Each journey gets one minute, with a 110-second outer timeout and 25 seconds for cleanup. Insufficient budget fails the job. A consistent exit 2 and matching failure report trigger recovery even if the smoke write fails. Before updating, the job requires agreement between clean main, the served marker, the dashboard build and the latest local omnislash ok or rolled-back row with a verified pass at or after that decision. Recovery requires a distinct SHA, unchanged Postgres tree, store loader, migration entrypoint, Bun floor and lockfile, and the same installed Bun version. Escalate any known incompatibility before deploying.

Under the deploy lock the job rechecks ownership, request, checkout, marker, served build and fetched pin. It restores only the service checkout, installs frozen dependencies, rebuilds and restarts both units. Only after verifying the restored build does it replace the marker, record rolled-back and run a separate journey once. The new decision hides earlier passes. If any step fails, treat service state as unknown. Compare checkout, marker, both units, actual build, journal and status before intervention.

Reconcile by reverting the offending change on latest main through a reviewed PR. Keep failed-target dispatch suppressed, verify the corrected main revision and CI, then deploy that exact pin and confirm a fresh pass before resuming automation. Never push from the service checkout or undo database changes automatically.

To revert, wait for the unit to finish, restore the saved unit, script directory and environment, then run `systemctl daemon-reload`. Revert the product change together with the job and deploy the reviewed revert. Check the actual served SHA before trusting or restoring a marker. Checkout rollback never undoes database changes. Keep the last three private pre-migration dumps for separately reviewed database recovery. Only operators replace the installed job. Migration code runs from the target checkout.

For offline packaging, `DESTDIR=/absolute/staging/path bash ops/deploy/install.sh` stages the job and unit without systemd or host checks. This does not certify browser compatibility.

## Automatic main deployment

Install the listener separately after review. Keep the existing deploy service disabled for boot and available for API starts. No public listener, CI secret or runner is needed. Check Git access as omnislash, trusted HTTPS for GitHub and the local API, and Bun at /usr/local/bin/bun. Keep config and credentials outside the checkout.

Create /etc/omnislash/ci-deploy.env as root, mode 0600. Set CI_DEPLOY_ORIGIN to the canonical local HTTPS API origin with no path or trailing slash. Set CI_DEPLOY_TOKEN_FILE to the absolute path of the existing single-line private bearer file readable by omnislash. For unavailable DNS set CI_DEPLOY_RESOLVE to the same hostname, port and numeric address joined by colons. Use a bare IPv6 address after the port if needed. Curl retains hostname verification. Only the local request receives the header via stdin.

Stage from a trusted copy with an empty temporary DESTDIR. For installation as root, save any prior files, stop the timer and wait for any active check to finish. Use the same commands with DESTDIR empty.

```sh
install -Dm644 ops/deploy/ci-deploy.ts "$DESTDIR/usr/local/lib/omnislash-ci-deploy/ci-deploy.ts"
for unit in omnislash-ci-deploy.service omnislash-ci-deploy.timer; do
  install -Dm644 "ops/deploy/$unit" "$DESTDIR/etc/systemd/system/$unit"
done
systemd-analyze verify "$DESTDIR"/etc/systemd/system/omnislash-ci-deploy.{service,timer}
```

Keep installed files and parent directories root-owned. Run `systemctl daemon-reload`. Before enabling, use a transient oneshot with the same private environment and identity. This reads Git and possibly public CI but never writes intent or posts.

```sh
systemd-run --wait --pipe --collect -p User=omnislash -p Group=omnislash \
  -p EnvironmentFile=/etc/omnislash/ci-deploy.env -p Environment=HOME=/home/omnislash \
  /usr/local/bin/bun --no-env-file /usr/local/lib/omnislash-ci-deploy/ci-deploy.ts --dry-run
systemctl enable --now omnislash-ci-deploy.timer
```

The next tick catches missed pushes by checking only current main. An unchanged served SHA costs no REST calls. Pending CI polls every two minutes, terminal failures and consumed attempts every ten minutes. GitHub 403/429 pauses REST for an hour across tips. The public budget is shared. Busy or failed connection retries on the next tick. Keep /var/lib/omnislash-ci-deploy intact across upgrades and rollback. Intent precedes the POST. A lost response, interrupted start or rollback requires investigation and a new green run attempt for an unserved tip. Rerun all jobs so both results belong to that attempt.

Inspect `journalctl -u omnislash-ci-deploy.service -u omnislash-deploy.service` and `ob deploy status --json`. Confirm target omnislash, exact SHA, result ok, dashboard build-commit and fresh verified smoke. Report missing evidence or the failed step separately. A served SHA suppresses further requests only while it remains served. Keep dispatch stopped after recovery until the failed target is suppressed. Investigate and use the existing manual recovery procedure for a fresh check.

To stop or roll back, run `systemctl disable --now omnislash-ci-deploy.timer`, wait for both oneshots to finish and check status. Restore saved listener files and config or remove only these listener files, then reload systemd. Leave durable state in place. This does not undo a deployment or database change.

### Manual fallback with the listener stopped

Before a manual start, check status and the journal and rule out pending requests. Preserve existing intent. For an unserved consumed attempt require a new successful full rerun. For a served revision needing fresh smoke, keep the existing record. Before either manual path, reserve the current qualifying attempt as omnislash in the private state directory (create it mode 0700 even before installation). Set SHA, RUN_ID and ATTEMPT together from the validated GitHub evidence. Hold the lock in the same shell through dispatch. Stop on any error.

```sh
set -eu
cd /var/lib/omnislash-ci-deploy
exec 9>lock
flock -n 9
key="$SHA-$RUN_ID-$ATTEMPT"
# Under the lock, recheck status, intent and pending requests before continuing.
# Refuse an existing reservation for an unserved tip unless a manual start
# demonstrably never reached acceptance. Never clear an uncertain intent.
if [ ! -s "$key" ]; then
  umask 077
  printf '%s\n' intent > "$key.tmp"
  sync "$key.tmp"
  mv "$key.tmp" "$key"
  sync -f .
fi
```

Recheck main and use only the reserved SHA for dispatch. Release the lock with `exec 9>&-` after dispatch or on abort. Keep the reservation on acceptance, uncertainty and rollback. Restore the timer only after checking the request and service state. The automatic listener never retries this reservation.
