# Offline deployment status publisher

This staged library has no dispatcher, network client, key, service or workflow activation.
The tests supply a synchronous synthetic GitHub transport. Run them from the repository root with
`bun test platform/cli-core/test/deploy-{evidence-socket,publisher,reconcile}.test.ts` on Linux.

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

Use one stable, private, pre-synced local directory (mode 0700, owned by the service,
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

Provisioning, authenticated inventory, signing, cross-user delivery, staging, live
push verification and cutover remain operator work. Keep the current fallback under
one owner until verified handover.
