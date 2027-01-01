# Standalone HTTPS API

Install Bun 1.5.0 (see `.bun-version`) and run `bun install --frozen-lockfile` from the checkout root.
Prepare the store separately. Run `bun apps/cli/src/api/serve.ts` with these settings.

| Environment | Value |
| --- | --- |
| OMNISLASH_WEB_TLS_CERT, OMNISLASH_WEB_TLS_KEY | Required paths to a readable PEM certificate chain and matching private key |
| OMNISLASH_CONSENT_DIR | Private directory containing nonempty UTF-8 about.html, privacy.html and terms.html |
| OMNISLASH_API_BIND | Listen address, default 127.0.0.1 |
| OMNISLASH_API_PORT | Decimal port 1–65535, default 5050 |
| OB_API_TOKEN_FILE | Admin bearer token file, mode 0600, default ~/.ob_api_token |
| OMNISLASH_STORE | Defaults to postgres with OMNISLASH_PG_URL or OMNISLASH_PG_URL_FILE. For local SQLite use sqlite and OMNISLASH_DB. |

Keep secrets and pages outside the checkout. Restart after replacing them.
Only /about, /privacy and /terms serve public HTML via GET and HEAD.
The existing /api/ob handler owns authentication, Google callbacks, webhooks and streams.
The store opens on demand. Startup runs no migrations. Prepare PostgreSQL migrations before serving.
SQLite retains its normal initialization on first store access.

## Local verification

Run `bun test apps/cli/test/api-serve.test.ts` with OpenSSL installed. The test generates
a disposable certificate, starts the entrypoint on loopback with an isolated home,
checks public pages and bearer access, and exercises startup failures.
No running database or external service is needed.

## Disposable local development

For hot reload, run this from a clean checkout without local environment files.
Use an unused loopback port and stop with Ctrl-C. The subshell removes its
temporary home, test credentials, pages and SQLite database on exit.

```sh
(
  set -eu
  umask 077
  tmp=$(mktemp -d)
  trap 'rm -rf -- "$tmp"' EXIT
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost \
    -addext subjectAltName=IP:127.0.0.1 -keyout "$tmp/key" -out "$tmp/cert"
  openssl rand -hex 32 > "$tmp/token"
  for page in about privacy terms; do echo "$page" > "$tmp/$page.html"; done
  env -i PATH="$PATH" HOME="$tmp" OB_API_TOKEN_FILE="$tmp/token" \
    OMNISLASH_API_BIND=127.0.0.1 OMNISLASH_API_PORT=15050 \
    OMNISLASH_WEB_TLS_CERT="$tmp/cert" OMNISLASH_WEB_TLS_KEY="$tmp/key" \
    OMNISLASH_CONSENT_DIR="$tmp" OMNISLASH_STORE=sqlite \
    OMNISLASH_DB="$tmp/test.db" OMNISLASH_DB_CREATE=1 \
    bun --hot apps/cli/src/api/serve.ts
)
```

Bun 1.5 defaults to production serving. Setting `NODE_ENV=development` alone
does not enable hot reload. Keep the service, built dashboard and tests on
their ordinary commands. The dashboard uses Vite for development.

## Deployment and recovery

Keep automatic dispatch disabled through the merge. Before deployment,
operators must clear the rollout hold, verify Bun 1.5.0 or newer on the
deployment and service paths, and agree on a manual recovery plan.

Changing `.bun-version` makes the previous revision ineligible for automatic
rollback under `compatible()`. Never bypass that check. Follow the
[deployment procedure](../deploy/README.md) with automation stopped. Inspect
both services and the actual served revision, then deploy a reviewed revert
on main with its matching runtime, launcher and site configuration. Verify
the served revision before trusting the marker. A checkout revert does not
restore the database. Review any database recovery separately.
