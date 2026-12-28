# Deploying OmniSlash

## Operator rollout on CT 143

Use a maintenance window. Wait for the existing job to finish and save the installed unit, script directory, environment and served marker for rollback. Replace the existing oneshot in place. Leave it disabled. Both API and manual starts consume the same request and lock under `/var/lib/omnislash`. No timer or second service is needed.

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

The job timestamps the deploy decision before restart and the smoke at launch. A pass older than the latest decision is hidden even on the same SHA. Refusals and rollbacks also advance the cutoff. The runner gets one minute for the journey, a 110-second outer timeout and 25 seconds for cleanup before forced termination. The job reserves time for recording within the 20-minute budget. Missing, late, oversized or inconsistent evidence produces an error. The job stores a validated summary and records the failed step’s fixed name alongside it when available. Missing or invalid reports use the step `evidence`. A failed write appears in the journal. Neither failure rolls back a successful deploy. Inspect private runner state under the service home after a forced stop. Use the dashboard smoke cleanup command for an outstanding synthetic run.

To revert, wait for the unit to finish, restore the saved unit, script directory and environment, then run `systemctl daemon-reload`. Revert the product change together with the job and deploy the reviewed revert. Check the actual served SHA before trusting or restoring a marker. Checkout rollback never undoes database changes. Keep the last three private pre-migration dumps for separately reviewed database recovery. Only operators replace the installed job. Migration code runs from the target checkout.

For offline packaging, `DESTDIR=/absolute/staging/path bash ops/deploy/install.sh` stages the job and unit without systemd or host checks. This does not certify browser compatibility.
