# Deploying OmniSlash

## Operator rollout on CT 143

Use a maintenance window. Wait for the existing job to finish and save the installed unit, script directory, environment and served marker for rollback. Replace the existing oneshot in place. Leave it disabled. After cutover, use only the installed listener below for automatic and manual requests through the private API.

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
4. Verify `systemctl cat omnislash-deploy.service` and existing failure/recovery notification units. After listener installation and cutover, check a changed revision with `ob deploy status --json` and `journalctl -u omnislash-deploy.service`. Require the exact served SHA and dashboard build-commit, result ok and a fresh verified pass. For unchanged main use the manual command below and expect refusal with zero new requests and unchanged evidence. Investigate missing or stale smoke separately. Never start again for repeat smoke. A stale pin records refusal and exits 3. A failed backup, migration or build restores the checkout. Restart or serving check failure requires inspection of both units and the served marker before retrying.

## Evidence and recovery

**Breaking change for operators.** Reinstall the reviewed job during a maintenance window. Keep automatic dispatch stopped until failed revisions are durably suppressed across retries, restarts and new CI attempts. Preserve listener intent and pending requests for investigation. The job itself provides no replay protection. A manual unpinned start also selects current main and can redeploy the failed revision.

The deploy row records which revision was served. Only a fresh, recorded Jasper pass completes the unit successfully after deployment. A stale pin still exits 3. Every failed or unverified journey exits 1 and triggers the existing failure notification, even after verified recovery. Inspect both candidate and recovery entries in the journal. Missing, inconsistent, stale, oversized, non-private or timed-out reports, runner errors and failed pass writes require investigation. They leave the checkout in place. Check private runner state after forced termination and use dashboard smoke cleanup for an outstanding synthetic run.

The job reserves the final eight minutes of the 20-minute unit for recovery. Each journey gets one minute, with a 110-second outer timeout and 25 seconds for cleanup. Insufficient budget fails the job. A consistent exit 2 and matching failure report trigger recovery even if the smoke write fails. Before updating, the job requires agreement between clean main, the served marker, the dashboard build and the latest local omnislash ok or rolled-back row with a verified pass at or after that decision. Recovery requires a distinct SHA, unchanged Postgres tree, store loader, migration entrypoint, Bun floor and lockfile, and the same installed Bun version. Escalate any known incompatibility before deploying.

Under the deploy lock the job rechecks ownership, request, checkout, marker, served build and fetched pin. It restores only the service checkout, installs frozen dependencies, rebuilds and restarts both units. Only after verifying the restored build does it replace the marker, record rolled-back and run a separate journey once. The new decision hides earlier passes. If any step fails, treat service state as unknown. Compare checkout, marker, both units, actual build, journal and status before intervention.

Reconcile by reverting the offending change on latest main through a reviewed PR. Keep failed-target dispatch suppressed, verify the corrected main revision and CI, then deploy that exact pin and confirm a fresh pass before resuming automation. Never push from the service checkout or undo database changes automatically.

To revert, wait for the unit to finish, restore the saved unit, script directory and environment, then run `systemctl daemon-reload`. Revert the product change together with the job and deploy the reviewed revert. Check the actual served SHA before trusting or restoring a marker. Checkout rollback never undoes database changes. Keep the last three private pre-migration dumps for separately reviewed database recovery. Only operators replace the installed job. Migration code runs from the target checkout.

For offline packaging, `DESTDIR=/absolute/staging/path bash ops/deploy/install.sh` stages the job and unit without systemd or host checks. This does not certify browser compatibility.

## Automatic main deployment

**Breaking operator change.** Leave the listener uninstalled and disabled until the rollout handoff. Keep the existing fallback until then. During cutover retire the previous dispatcher before installing the reviewed listener. Reconcile pending requests and failed or uncertain targets against the durable reservations before enabling. Stop if evidence is incomplete. The API and job do not enforce this policy for callers bypassing the listener. Keep the existing deploy service disabled for boot and available for API starts. No public listener, CI secret or runner is needed. Check Git access as omnislash, trusted HTTPS for GitHub and the local API, and Bun at /usr/local/bin/bun. Keep config and credentials outside the checkout.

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
  -p StateDirectory=omnislash-ci-deploy -p StateDirectoryMode=0700 \
  /usr/bin/flock -n /var/lib/omnislash-ci-deploy/lock /usr/local/bin/bun --no-env-file /usr/local/lib/omnislash-ci-deploy/ci-deploy.ts --dry-run
```

Only after cutover checks pass, run `systemctl enable --now omnislash-ci-deploy.timer`. Each minute the listener checks current main. A served or reserved tip costs no REST calls. For an unserved new SHA it verifies the newest matching push twice, regardless of CI status or conclusion. Missing runs, superseded tips and transient errors defer two minutes, invalid evidence ten minutes and GitHub 403/429 one hour across tips. Quiet ticks exit zero. Configuration and state errors fail the check.

Keep `/var/lib/omnislash-ci-deploy` intact across upgrades and rollback. Under the same lock both modes persist a file named by full SHA before POST. Version 1 JSON stores requestId (a fresh lowercase UUID v4), sha, UTC time, source (push or manual), runId and attempt (both null for manual), and state (intent or accepted). Older SHA-run-attempt files and interrupted writes also block dispatch. Only curl 6 or 7 or the API's explicit busy conflict permits a fresh check and retry. Acceptance proves dispatch only.

Inspect `journalctl -u omnislash-ci-deploy.service -u omnislash-deploy.service`, pending requests and `ob deploy status --json`. For uncertain starts, lost responses or rollback stop automation, preserve evidence and investigate. Never clear a reservation or rerun CI to bypass it, even if main returns to that SHA. Follow the reviewed main revert procedure above for a failed revision.

To stop or roll back, run `systemctl disable --now omnislash-ci-deploy.timer`, wait for both oneshots to finish and check status. Restore saved listener files and config or remove only these listener files, then reload systemd. Leave durable state in place. This does not undo a deployment or database change.

### Stage evidence for offline verification

From a trusted reviewed checkout, use Bash and Python 3 to stage a new directory under a private parent you own. Keep both trees and their ancestors under trusted control throughout staging and verification. Use absolute destinations without symlinks or dot components. The command never installs files or starts services.

```sh
parent=$(mktemp -d) || exit 1
ops/deploy/stage-evidence.sh "$parent/bundle" || exit 1
```

Require a successful exit and the final `SHA256SUMS`. Leave a failed tree aside and retry with a fresh destination. Independently compare the complete inventory and file bytes against these sources in a trusted checkout of the reviewed revision, relative to `ops/deploy`.

| Source | Bundle destination |
| --- | --- |
| `evidence/manager-exit.py` | `usr/local/lib/omnislash-deploy/manager-exit.py` |
| `evidence/bridge.py`, `evidence/listener_source.py`, `evidence/manager_source.py`, `evidence/mediated.py`, `evidence/operator.py`, `evidence/reader_input.py`, `evidence/reconcile.py`, `evidence/source_endpoint.py`, `evidence/source_services.py`, `evidence/supervisor.py` | Same names under `usr/local/lib/omnislash-deploy/evidence/` |
| `publisher/bridge.ts`, `publisher/client.py`, `publisher/github.ts`, `publisher/github_http.py`, `publisher/operator.ts`, `publisher/signer.ts`,  `publisher/publisher.ts`, `publisher/runner.ts` | Same names under `usr/local/lib/omnislash-deploy/publisher/` |
| `evidence/omnislash-deploy-evidence@.service` | `etc/systemd/system/omnislash-deploy-evidence@.service` |
| `evidence/omnislash-deploy-reader.service` | `etc/systemd/system/omnislash-deploy-reader.service` |
| `evidence/manager.conf` | `etc/systemd/system/omnislash-deploy.service.d/manager.conf` |

Require only the 22 regular payloads above, their directories and the root manifest, which staging writes last. Reject symbolic links, missing or extra entries (including hidden files and empty directories), and modes other than 0755 for directories and 0644 for files. Recompute the manifest from the reviewed bytes in C order by destination path. Require exactly 22 LF-terminated lines, each with a lowercase SHA-256 digest, two spaces and the relative destination. Then run `(cd "$parent/bundle" && sha256sum -c SHA256SUMS)`. Checksums alone cannot detect extras or establish provenance. Offline verification leaves ownership, service access, journal delivery and publication untested.

Staging the [offline reconciliation library](evidence/README.md#offline-mediated-reconciliation) supplies no caller or launch authority. The supervisor still runs the direct operator with pipes and an empty environment.

The [guarded source libraries](evidence/README.md#offline-guarded-source-libraries) are importable from the bundle for offline review. Live use still requires distinct static identities, reader-only client access to the sockets, verified endpoint ownership and containment, and live validation of journal access and publication.

The [publisher command](publisher/README.md), local channel and [isolated evidence reader](evidence/README.md#inactive-isolated-reader) are staged only. Keep them inactive. The [guarded reader unit](evidence/README.md#inactive-local-channel) is for disposable bundles only. Never install it or supply `/etc/omnislash-reader/approved`. Before any future installation or start, follow the [recorder preflight](evidence/README.md#recorder-preflight). Verify the dedicated local static `omnislash-recorder` user and group and direct `/var/lib/omnislash-deploy-evidence` state. Stop on legacy links or incompatible ownership or modes before systemd can change them. Migration, reader service setup and cross-user access require separate work.

### Private deployment evidence

Keep automatic dispatch disabled pending coordinated cutover. Stop the listener and wait for both services to finish. Reconcile all claims and pending files before proceeding. Install the backward-compatible service reader first, then the authenticated API, then the sender last. Never downgrade a reader while correlated requests may exist. Direct SSH is operator-only with the listener stopped, both services idle and no pending request. It can replace the request file.

Both listener modes send one private `X-Omnislash-Deploy-Request` header with the reservation UUID and only the full lowercase sha in the JSON body. Under `/var/lib/omnislash` the API first persists `deploy-claims/<uuid>`, then atomically publishes `deploy-request`. Both hold exactly version 1, requestId and sha. Preserve claims indefinitely, including after uncertain starts. A claim alone consumes the ID. A pending malformed or correlated request blocks replacement. Plain empty and abbreviated pin files still work. On ambiguous starts never retry or fall back to SSH.

Under the deploy lock the service consumes a valid request and writes `deploy-results/<uuid>.json` once (0700 directory, 0600 files). Version 1 identifies requestId, invocationId, target omnislash, unit omnislash-deploy.service, requestedSha, resolvedSha, verified servingSha, start and finish times and intended exit. Candidate and recovery each carry sha, build, decisionAt, journey, recording and journey timestamps. Null means unknown or unattempted. A missing or invalid report counts as missing evidence even if an error was recorded. Recovery can be none, unsafe, failed, checkout only or verified. Only verified recovery proves restored service and smoke.

Check the unit journal for the receipt's exact systemd invocation (`journalctl -u omnislash-deploy.service _SYSTEMD_INVOCATION_ID=<invocationId>`). Require the literal message `deploy-complete request=<uuid> exit=<exit>` emitted after file and directory sync. Independently verify normal termination and actual exit for that invocation in systemd records. Use `systemctl show omnislash-deploy.service -p InvocationID -p ExecMainCode -p ExecMainStatus` only if the invocation still matches. Keep journal and receipt evidence private.

| Evidence | Decision |
| --- | --- |
| Missing or ambiguous reservation, old reservation without ID, intent only, mismatched UUID or pin, missing receipt, missing completion message, mismatched invocation or actual exit | Unresolved. A file can appear before acceptance or survive failed directory sync. Preserve evidence and investigate. |
| Accepted exact reservation and all confirmations above, exit 0, outcome pass, requested, resolved, candidate and serving SHA identical, build pass and fresh recorded passing candidate journey | Verified pass |
| Same confirmations, exit 3 and stale outcome | Refused even when the unit reports success |
| Same confirmations, exit 1 | Failed or unverified. Inspect candidate separately from restoration. A confirmed failure stands even if recording failed or recovery passed. |

Lock contention, early setup failure and interruption can leave no receipt. Publication failure exits 1 without a completion message or extra rollback. Never derive completion from the latest row, served marker or unit success alone. The CI publisher and live verification remain separate rollout steps.

### Manual fallback with the listener stopped

After installation only, stop the timer, wait for both services to finish and verify no active deployment or pending request in status, request storage and the journal. Set SHA to the exact current main tip (40 lowercase hex digits). Run as root using the installed service identity and environment. The listener checks main twice without GitHub Actions and refuses served or reserved revisions.

```sh
systemd-run --wait --pipe --collect -p User=omnislash -p Group=omnislash \
  -p EnvironmentFile=/etc/omnislash/ci-deploy.env -p Environment=HOME=/home/omnislash \
  -p Environment=PATH=/usr/local/bin:/usr/bin:/bin -p Environment=GIT_TERMINAL_PROMPT=0 \
  -p StateDirectory=omnislash-ci-deploy -p StateDirectoryMode=0700 -p UMask=0077 \
  /usr/bin/flock -n /var/lib/omnislash-ci-deploy/lock /usr/local/bin/bun --no-env-file /usr/local/lib/omnislash-ci-deploy/ci-deploy.ts --manual-sha "$SHA"
```

Inspect the output and verify the changed or unchanged evidence in step 4 before restoring automation. Stop on lock contention or uncertainty.

## Hosted deployment reporting

The independent `deploy-smoke` job on main pushes only reads individual commit statuses. It never starts or retries a deployment. It skips by default and a skip makes no verification claim. Before cutover, verify the publishing App’s actual numeric Bot user ID and its status on a real push. Set repository variable `OMNISLASH_DEPLOY_BOT_ID` to that ID, then set `OMNISLASH_DEPLOY_REPORTING` to `true`. A missing or invalid ID fails enabled runs. Delete the reporting flag or set it to `false` to disable future checks.

Only the newest `omnislash/deploy/<run_id>/<run_attempt>` status on the exact SHA counts. Only the configured Bot’s `success` with `verified` passes. The publisher must verify the service exit, journal and receipt for the current build and fresh Jasper smoke. A manual deployment or earlier attempt cannot satisfy this check.

- `deploy-failed`, `smoke-failed`, `recovery-verified` and `recovery-failed` all fail the push check, even after successful recovery.
- `stale-pin`, `superseded` and `unresolved` are distinct errors. Missing or pending evidence waits up to 25 minutes. A push superseded before reservation can leave no record and end unresolved.
- Untrusted, malformed or incomplete evidence and exhausted request budgets fail the check. Read the SHA, run, attempt and result in the job log.
