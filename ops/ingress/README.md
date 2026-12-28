# Rehearse independent HTTPS ingress

Run from the checkout with dependencies installed, Bun and OpenSSL available.

```sh
(
  set -eu
  home=$(mktemp -d)
  trap 'rm -rf "$home"' EXIT
  HOME="$home" bun test platform/cli-core/test/standalone-ingress.test.ts
)
```

The test trusts a disposable loopback certificate, runs the standalone router
and API against temporary SQLite, and checks the origin marker. A wrong HMAC
gets 401 and a signed ping gets 200 with its delivery ID. The authenticated
mint, browser redirect, one-time callback and three HTML pages use real
handlers. The site policy, forwarded host, pages, secrets, sender and token
exchange are fixtures. Redirects stay local to the test as response headers.
The wrong host and unknown path get an edge 404. Direct probes verify the
standalone router returns 404 for an unknown path and the API requires a
bearer for the wrong webhook method, callback suffix and anonymous mint.

Run the negative control from the same checkout. The temporary copy omits
only the callback rule. Expect the callback assertion to fail with 404
instead of 200. The original test stays unchanged.

```sh
(
  set -eu
  home=$(mktemp -d)
  dir=platform/cli-core/test
  probe=$(mktemp -d "$dir/negative.XXXXXX")
  trap 'rm -rf "$home" "$probe"' EXIT
  sed -e '/^        "GET \/api\/ob\/google\/callback",/d' \
      -e 's|from "\.\./|from "../../|g' \
      "$dir/standalone-ingress.test.ts" > "$probe/negative.test.ts"
  HOME="$home" bun test "$probe/negative.test.ts"
)
```

This proves no deployed configuration. The remaining steps are for an
owner-approved rehearsal and switch with the host operator. Keep the previous
origin available for rollback. Never use it as a fallback during verification.

## Capture before changing anything

1. Create a dated private directory outside Git with `umask 077`. Record UTC,
   operator, checkout SHA, current origin and fallback owner. Export zone DNS
   records (including proxy flags and TTL), tunnel ID, connector IDs and
   versions, ordered ingress JSON including final rule, origin Host, SNI and
   CA settings. For a managed tunnel save the result and version from
   `GET /accounts/{account}/cfd_tunnel/{tunnel}/configurations`. For local
   management save the active config file and unit arguments privately.
2. Export Access applications and their policies in precedence order, path
   scopes, service-token references, redirects, rewrites, cache and firewall
   rules. Save current GitHub hook IDs, URLs, active flags, events, content
   type, SSL verification and last delivery IDs. Record Google web client
   redirect allowlist and consent homepage, privacy and terms URLs.
3. Save `systemctl cat omnislash-api omnislash-ob-web certbot.service certbot.timer`,
   enabled/active states, listener addresses, renewal lineage, deploy hook,
   certificate fingerprints and expiry. Securely snapshot the matching unit,
   environment, consent and TLS files with modes and ownership. Record both
   client base sources, `github_webhook_url` and `google_oauth_redirect_uri`
   from the serving store. Keep secret references and recovery versions only
   in the inventory. Exclude tokens, signatures, OAuth queries and bodies
   from logs. Check the backup can be read before proceeding.

## First match wins

Use the exact API hostname and anchored paths. Send each exception to the
[standalone API](../api/README.md) over verified HTTPS. Overwrite forwarded
host and scheme at the trusted boundary, preserve query strings and raw body,
and disable caching and login redirects for these exceptions. Enforce method
at the edge or application where tunnel rules can only match host and path.

| Order | Public exception | Application guard |
| --- | --- | --- |
| 1 | POST `/api/ob/github/webhook` | HMAC over original bytes |
| 2 | GET `/api/ob/google/auth`, GET `/api/ob/google/callback` | Minted state |
| 3 | GET or HEAD `/about`, `/privacy`, `/terms` | Fixed consent files |

Next route protected API traffic under `/api/ob` to the same API with
Access and bearer checks. Keep POST `/api/ob/google/auth-url` protected.
Route only the explicit dashboard host to its protected web unit. End with
`http_status:404`. Never bypass Access for an entire API prefix. Verify
wrong hosts, suffixes, methods and anonymous mint cannot reach another
service or succeed. Check origin logs and `x-served-by: omnislash-api`.

## Proof required before retirement

- On the origin inspect `systemctl list-timers certbot.timer`,
  `journalctl -u certbot.service` and `ob jobs summary` for cert-renew.
  Use the existing local renewal and reporting hook. Keep generic sync off.
  Under approval run `certbot renew --cert-name "$lineage" --dry-run`.
  A staging pass alone is insufficient. Observe a real issuance, verify the
  deploy hook installs matching chain and key with restricted permissions
  and restarts each affected [service](../services/README.md). These units
  read TLS at startup. Compare pre/post serial, SHA-256 fingerprint and dates
  against the installed leaf on each listener, using its own port and name.

  ```sh
  openssl x509 -in "$cert" -noout -serial -dates -fingerprint -sha256
  openssl s_client -connect "127.0.0.1:$port" -servername "$name" \
    -verify_hostname "$name" -verify_return_error -CAfile "$ca" </dev/null >peer.pem &&
    openssl x509 -in peer.pem -noout -serial -dates -fingerprint -sha256
  ```

  Check the external chain separately because the edge may terminate TLS.
- On desktop and Mac independently check the selected server and effective
  `OMNISLASH_API`, then `OMNISLASH_API_URL_FILE` or `~/.omnislash_api_url`.
  Confirm the intended HTTPS base in each normal launch environment. Run
  `ob next` on each and correlate UTC and authenticated reads with new API
  logs. Verify dashboard sign-in and realtime updates.
- Fetch each consent URL anonymously and compare content and links with the
  approved pages. Compare the exact HTTPS callback including path and port
  with the Google registration, configured override and decoded redirect_uri
  from `ob google auth-url`. With owner consent complete hosted sign-in,
  confirm callback success and a read on the expected account. CLI loopback
  sign-in alone does not exercise this route.
- Match the serving webhook setting to the active hook and verify the
  receiver secret reference. With owner approval redeliver a known signed
  event. Correlate delivery ID, event, UTC, provider response and receiver
  record on the new host. For an ID already stored, require 200 with the same
  delivery ID and `duplicate: true` and no second event. To prove fresh
  ingestion, obtain approval for a new ping or observe a new signed event.
  Require a new receiver row and matching ID with 200 and `ping: true` for
  ping or 202 for other accepted events. A login page returning 200 fails.
- Compare `ob jobs summary` with the failing attempt detail. The tunnel
  check can flag stale connector versions, unavailable update information
  or failed reads. Inspect connector sessions and logs separately, then DNS,
  rule selection, Access decisions, SNI trust and origin responses in order.
  A successful connector check cannot establish signed delivery. An empty
  setting on a different client cannot establish an outage.

## Switch and rollback

Record owner approval, time and exact route diff before switching. Repeat
the client, denial, sign-in and delivery checks after switching. Retain the
old service until both operators accept all evidence including real renewal.
On a mismatch freeze changes, restore the saved origin and TLS pair first,
restart affected units and check their listeners. Restore the previous
ordered tunnel config and Access policies together, DNS and proxy flags,
then changed hook URLs, OAuth registration and client bases from the export.
Verify propagation, both client reads, consent, sign-in and signed delivery
against the previous origin. Record the failed step and recovery time privately.
