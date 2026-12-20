# Linux HTTPS services

Use a trusted Linux release with systemd, Bash, GNU coreutils, grep, diffutils,
Git, curl and Bun at least as new as `.bun-version` at `/usr/local/bin/bun`.
Provide an existing non-root `omnislash:omnislash` account with private writable
`/home/omnislash`, a reviewed checkout at `/opt/omnislash` and an already
migrated PostgreSQL database. As that account in the checkout, run
`bun install --frozen-lockfile` and
`BUILD_COMMIT="$(git rev-parse HEAD)" bun run --cwd apps/ob-dashboard build`.
Record the full expected and previous SHAs and retain the previous build.

## Supply site settings separately

Create root-owned mode 0600 systemd EnvironmentFiles under `/etc/omnislash`.
Both are mandatory. Use literal absolute paths, one assignment per line.
Systemd reads them before dropping privileges. Never source them in a shell.
Keep HOME, store, executable and working paths as shipped. Leave
`OMNISLASH_PG_URL` unset, even as an empty assignment. Keep the local CLI in
Postgres mode. Both units use the same files as the deploy unit. Provision
`/home/omnislash/.omnislash_pg_url` (one direct PostgreSQL URL) and
`/etc/omnislash/master.key` (base64 of the existing 32-byte key) separately,
owned by the service account, mode 0600. Preserve that key across upgrades.

Example `api.env` with default bind and token location

```ini
OMNISLASH_API_BIND=127.0.0.1
OMNISLASH_API_PORT=5050
OMNISLASH_WEB_TLS_CERT=/etc/omnislash/api.crt
OMNISLASH_WEB_TLS_KEY=/etc/omnislash/api.key
OMNISLASH_CONSENT_DIR=/etc/omnislash/consent
OB_API_TOKEN_FILE=/home/omnislash/.ob_api_token
```

Supply a private mode 0600 admin token file owned by the service account and
readable nonempty UTF-8 about.html, privacy.html and terms.html in the consent directory.

Example `ob-web.env` with default bind

```ini
HOST=127.0.0.1
PORT=5070
OMNISLASH_WEB_TLS_CERT=/etc/omnislash/dashboard.crt
OMNISLASH_WEB_TLS_KEY=/etc/omnislash/dashboard.key
```

Provide matching certificate chains and private keys readable by the account.
Restrict key access. Use ports 1–65535. Team mode and failed team lookups
still constrain dashboard binding to loopback. Always use the unit because
the bare dashboard entry can serve HTTP when a TLS setting is missing.

API deploys default off. Only on a deploy host with the separate
[deploy job](../deploy/README.md) configured, set
`OMNISLASH_API_DEPLOY_ENABLED=1` in api.env. Match any deploy target and
request path overrides with that job. Its existing sudo contract permits
`omnislash` as root without a password via `sudo -n` for exactly

```text
/usr/bin/systemctl start --no-block omnislash-deploy.service
/usr/bin/systemctl restart omnislash-api.service omnislash-ob-web.service
```

Do not set NoNewPrivileges on the API when using this opt-in.

## Install and validate in a maintenance window

1. Wait for deploys to finish. Back up both prior units under
   `/etc/systemd/system`, drop-ins, enablement state, site files,
   `/usr/local/lib/omnislash/preflight.sh` and `/usr/local/bin/ob`, preserving
   ownership and links. Check for conflicting overrides. Move a foreign shim
   aside after backup. Installation refuses differing content or a symlink.
2. From a trusted root-controlled release copy run `bash ops/services/install.sh`
   as root. It installs two units and two executables only. For inspection,
   use `DESTDIR="$(mktemp -d)"` exported before running as an ordinary user.
   Staged files belong to that user and retain production paths.
3. Before starting, run `systemd-analyze verify /etc/systemd/system/omnislash-{api,ob-web}.service`.
   Check site file ownership and validate each service's inputs as root with
   transient checks only. Preflight checks file access and presence. Verify
   certificate trust, key pairing and database readiness separately.

   ```bash
   (
     for role in api ob-web; do
       systemd-run --wait --collect --pipe --uid=omnislash --gid=omnislash \
         --working-directory=/opt/omnislash -p "EnvironmentFile=/etc/omnislash/$role.env" \
         --setenv=HOME=/home/omnislash --setenv=OMNISLASH_STORE=postgres \
         --setenv=OMNISLASH_PG_URL_FILE=/home/omnislash/.omnislash_pg_url \
         --setenv=OMNISLASH_MASTER_KEY_FILE=/etc/omnislash/master.key \
         --setenv=OB_API_TOKEN_FILE=/home/omnislash/.ob_api_token \
         --setenv=OMNISLASH_API_BIND=127.0.0.1 --setenv=OMNISLASH_API_PORT=5050 \
         --setenv=PORT=5070 /usr/local/lib/omnislash/preflight.sh "$role" || exit 1
     done
   )
   ```

4. Only after both pass and rollout is approved, run `systemctl daemon-reload`
   then `systemctl restart omnislash-api.service omnislash-ob-web.service`
   as root. Check both journals and listeners, trusted HTTPS consent and
   authenticated API reads, dashboard sign-in and realtime. Compare checkout
   HEAD and the single dashboard root HTML `meta[name="build-commit"]` value
   with the expected full SHA using the deploy script's `checkBuild` check.
5. On failure stop both, restore the saved checkout, dependencies, build,
   units, drop-ins, helper, shim and configuration, removing newly installed
   files with no predecessor. Reload systemd, restore prior activation and
   enablement together and repeat checks against the previous SHA.
