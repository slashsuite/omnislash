# Offline deployment status publisher

This command is staged for offline verification only. Nothing installs it, provisions an
App or starts a service. Run the Linux tests from the repository root with
`bun test platform/cli-core/test/deploy-*.test.ts`. They use scratch bundles, fake
HTTPS and disposable keys. Never point a test at GitHub or a live installation.

## Inactive command contract

Keep the [guarded reader unit](../evidence/README.md#inactive-local-channel)
inactive. Its effective socket group could otherwise expose publisher material.
The unit hides configuration, runtime inventory and intents. Readiness cannot
prove isolation or access to private evidence and journals. No publisher
service or automatic ordering is supplied.

For a future launch, a trusted operator supplies the full 40-character lowercase hexadecimal push SHA.
Prepare all inputs first, start the one-shot supervisor immediately before invocation
and connect within its eight-second window. For future `Type=notify` ordering,
the trusted launcher supplies an absolute filesystem `NOTIFY_SOCKET` only to
the supervisor. Wait for the manager to receive `READY=1` before starting the
publisher. A probe consumes the sole connection. Readiness conveys no deployment
result. Run the publisher from `/` with an empty environment,
as the static nonroot `omnislash-publisher` account with its exclusive primary group
and no other groups. The only invocation is
`/usr/local/bin/bun /usr/local/lib/omnislash-deploy/publisher/operator.ts <sha>`.
Verify the binary and staged code separately. Keep the service inactive pending
identity, key custody, hardening and cutover checks.

Provision these root-owned single-link regular files with mode 0640 and the publisher
group. Limit each to 64 KiB. Every ancestor must be a root-owned directory without
group or other write access. No symlinks. JSON is compact UTF-8 as emitted by
`JSON.stringify`, optionally followed by one LF, with exactly the fields shown.
Replace synthetic positive safe integer IDs with independently verified values.

- `/etc/omnislash-publisher/pins.json` holds the five IDs.
- `/run/omnislash-publisher/inventory.json` repeats all five, binding the complete
  independently verified installation to one push and attempt. Use epoch milliseconds,
  valid from issuance up to but excluding expiry, for at most five minutes.
- `/etc/omnislash-publisher/app.pem` holds the RSA private key. Only the isolated
  signer reads it. The signer receives the pinned App ID and issue and expiry seconds.

```json
{"appId":14,"installationId":13,"ownerId":11,"repositoryId":12,"botId":15}
```

```json
{"appId":14,"installationId":13,"ownerId":11,"repositoryId":12,"botId":15,"sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","runId":42,"attempt":2,"issuedAt":1767225600000,"expiresAt":1767225900000,"installation":{"app_id":14,"id":13,"account":{"id":11,"login":"slashsuite"},"suspended_at":null,"repository_selection":"selected","permissions":{"metadata":"read","statuses":"write"},"total_count":1,"repositories":[{"id":12,"full_name":"slashsuite/omnislash","owner":{"id":11,"login":"slashsuite"}}]}}
```

After local reconciliation each public main-tip, workflow-run and main-tip sequence
uses verified TLS without credentials. The command reopens both inputs before
signing and before and after each public sequence and each authenticated exchange,
including status readback. Even replacement with identical bytes invalidates the
invocation. Keep evidence stable through readback. The only outputs are
`confirmed` (0, delivery including a failure status), `withheld` (1) and
`uncertain` (2).

## Trust boundary

Call `publish` with a one-shot reconciliation callback and independent trusted operator inputs.
Only the synced return value of the private reconciler qualifies. A visible output file can
precede directory sync. Never read that file to authorize a write. The publisher needs no
checkout, journal, deployment credentials or environment configuration.

Use `publish(operator, reconciliation(run))`. Each callback invocation calls the trusted
synchronous runner once with only `{ maxBuffer: 1024, timeout: 10000 }` (bytes and milliseconds).
The runner owns the isolated interpreter, fixed code and private inputs, starts with an
empty environment and accepts no caller command or paths. It must enforce the limits
during capture, terminate on overflow or timeout, and report both pipes at EOF only
after complete capture. Reject uncertainty and keep all diagnostics private.

On the evidence side, write only the bytes from `reconcile_bytes(sha, **dependencies)`
to stdout. No decision produces zero bytes. A decision requires clean exit, empty
stderr and exactly one compact, sorted ASCII JSON object followed by LF. The bridge
checks the four fields and compares the original bytes, rejecting duplicate keys and
trailing data. The publisher still checks the current push independently. The staged adapter is
`publish(operator, reconciliation(decisionRunner(sha)))`. Supply the full
lowercase SHA from the trusted push. Run as `omnislash-publisher` only
after the [one-shot supervisor](../evidence/README.md#inactive-local-channel)
is listening. Keep raw evidence, journal and deployment paths inaccessible.

The runner starts `/usr/bin/python3 -I -B /usr/local/lib/omnislash-deploy/publisher/client.py`
in `/`. The client authenticates the reader, writes the SHA plus LF,
half-closes and requires one complete length-prefixed frame and EOF within
nine seconds. Bun caps capture and kills the client at 9.5 seconds, leaving
margin within the bridge deadline. Nothing installs or activates this path.

- Pin the dedicated App, installation, organization, repository and App bot numeric IDs
  outside the checkout. Verify the bot separately during installation. Supply a fresh
  authenticated current main push envelope for the fixed CI workflow on every call to
  `current`. A changed run or attempt requires its own proof. Missing evidence stays silent.
- Supply `inventory` as the complete authoritative installation grant with account,
  suspension, permissions, selection, total count and repositories. This must come from
  independent operator verification. A narrowed installation token cannot prove the
  full installation grant. Both must cover only slashsuite/omnislash with commit statuses
  write and metadata read. The token's repository listing is checked separately.
- Keep signing outside the library. The clock returns epoch milliseconds and the signer
  takes App ID and epoch seconds. Reject tokens with more than one hour remaining at receipt.
  The transport must bound requests and response sizes,
  reject redirects before following them, never retry writes, return decoded JSON and
  report pagination accurately in `more`. Never log credentials, bodies or exceptions.
  The listing must preserve GitHub's newest-first order.

## Persistence and recovery

Pre-provision one stable, private, pre-synced local directory
`/var/lib/omnislash-publisher-intents` (mode 0700, owned by the service,
trusted parents, Linux procfs) across all invocations. Exclusive creation serializes
writers per SHA, run and attempt. File and directory sync precede the one status POST.
Keep all intents permanently, even empty files. Losing or replacing the directory loses
duplicate protection. No other writer may use the App.

A matching terminal status from the pinned bot confirms publication, including a
reported deployment failure. Only `verified` produces success. A withheld result
provides no confirmation. An uncertain result may mean a crash before send, a lost
response or delayed visibility. Reconcile again for readback only after reservation.
Never delete an intent or retry a status write to resolve uncertainty. A complete
bounded lookup is required to establish absence. A newer conflicting status wins.

Provisioning, authenticated inventory, key custody, cross-user delivery, live
push verification and cutover remain operator work. Keep the current fallback under
one owner until verified handover.
