# Standalone HTTPS API

Install Bun and run `bun install --frozen-lockfile` from the checkout root.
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

To roll back, restore the previous launcher together with its matching site configuration.
