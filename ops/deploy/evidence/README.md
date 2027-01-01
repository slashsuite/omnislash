# Deployment manager exit evidence

This bundle is inactive. The deploy installer leaves it alone. It requires
systemd 251 or newer for the five `MONITOR_*` fields and a dedicated handler
instance for the deployment unit. The drop-in appends both triggers, preserving
the existing failure and recovery handlers.

The collector accepts only `omnislash-deploy.service`, a nonzero lowercase
32-digit hex monitored invocation ID, and normal exits with these exact pairs.

| Service result | Numeric exit status | Meaning |
| --- | --- | --- |
| success | 0 | Normal zero exit |
| success | 3 | Refusal, accepted by SuccessExitStatus |
| exit-code | 1 | Failure |

The private state directory contains one immutable-by-convention
`<invocationId>.json` per captured invocation. Version 1 contains only
`version`, `unit`, `invocationId`, `serviceResult`, `exitCode` (exited),
`exitStatus` (integer) and `recordedAt` (UTC capture time to seconds).
The collector's own invocation and the latest unit state are irrelevant.
Notifications can coalesce or go missing. A missing, invalid or conflicting
record leaves the deployment unresolved. Even a zero exit proves no deployment
success. Reconciliation separately requires the matching accepted push
reservation, claim, receipt and post-sync journal evidence.

## Durability boundary

Publication links a synced anonymous file without replacement and then syncs
the directory. A visible file can survive a failed directory sync. **Before
consumption**, securely reopen the private directory and single-link regular
file, verify ownership, modes, exact schema and invocation binding, then
successfully fsync that same file and directory. Fail closed on any error.
An identical notification also revalidates and re-syncs the original record,
preserving its timestamp. A conflict fails and leaves the first record intact.

## Before activation

Run `bun test platform/cli-core/test/deploy-manager-exit.test.ts` on Linux.
It stages the template and a deployment drop-in for offline systemd verification
and exercises the collector with synthetic data. No daemon is needed.

## Recorder preflight

Before any future installation and before any start, verify a dedicated local
static `omnislash-recorder` user and group with no aliases or shared IDs.
Exclude root, nobody, the dynamic UID range 61184–65519, the deploy owner
and the reader. Check effective service identity separately.

Inspect the trusted path without following links. Both collector and recorder endpoint
use `/var/lib/omnislash-deploy-evidence` directly. If present, require a real
0700 directory owned by the recorder user and group and only single-link
regular 0600 records with that ownership. Stop on any symlink, including a
redirect to the old private directory, leftover private state or any other
incompatible state. Do this before systemd can change ownership through
`StateDirectory=`. Require a separate explicit migration. Never delete or
automatically convert state.

Separately, an operator must verify the target manager version, isolated
Python launch from the root-controlled path in the template, static recorder
state ownership and permissions, and filesystem support for O_TMPFILE,
linking via /proc/self/fd and directory fsync. Verify the effective sandbox,
both existing handlers and actual monitor delivery for all three exits and
rapid successive invocations in staging before enabling anything. Installation,
activation and live verification are separate work.

## Offline guarded source libraries

The [22-payload bundle inventory](../README.md#stage-evidence-for-offline-verification)
includes `evidence/source_endpoint.py` and `evidence/source_services.py` under
`usr/local/lib/omnislash-deploy/evidence/`. The staging test uses Python
`-I -B` in a scratch directory to check that both wrappers are callable and
that their endpoint, listener and manager modules resolve to the staged
files. The import check makes no service connections.

For any future live use, the deployment owner, recorder, reader and
publisher must have distinct verified static identities. Client access to
the guarded sockets is for the reader alone. The deployment owner and
recorder retain access to their respective private records. Verify socket
ownership and permissions, effective user separation, service containment,
journal visibility and integrated publication before activation. The
supervisor still uses direct mode.

## Offline manager exchange

The 22 staged payloads include `evidence.manager_source`, a library
only. Run `bun test platform/cli-core/test/deploy-manager-source.test.ts`.
The fixtures use separate processes and kernel credentials with a test-only
UID mapping. They cannot establish cross-user isolation.

A future trusted launcher must arrange a real Linux Unix-domain
`SOCK_SEQPACKET` connect and accept in separate processes under distinct,
verified static identities. Pass each endpoint once to `read(conn, invocation,
validate, *, reader, recorder, deadline)`, `session(conn, invocation, *, reader,
recorder, deadline)` or `serve(conn, *, reader, recorder, deadline)`. Each
closes its connection. Pin the two UIDs locally and share
an absolute monotonic deadline within the supervisor's eight-second budget.
A supervisor must still bound blocking filesystem calls and local validation.

Both ends check the opposite UID with SO_PEERCRED. Only the recorder opens
the fixed private path. It syncs the file and directory and checks their
names before sending the seven provisional fields. The reader validates the
canonical packet for the requested invocation. The trusted `read` callback must
return exactly True to request CHECK. The recorder rechecks the pinned
evidence before OK. Missing acknowledgement or any failure leaves the
attempt unresolved. Never retry within the exchange or use a detached copy.

For separate preparation and commit callbacks, keep the `session` context
open across both. It yields `(provisional, finish)`. Preparation may inspect
or modify the copy and return without sending CHECK. In commit, keep the
pins through durable output sync, then call `finish()` once. It sends CHECK,
requires exact OK, closes the connection and checks the original deadline
before returning pristine facts. Leaving without a successful finish fails.
An exception aborts the scope. Never reuse or retain the finish callback.

The transaction also requires successful completion of the outer
listener exchange and durable sync of the output file and directory. These
checks do not provide an atomic observation across sources.
OK covers only the instant of the final check. Neither the callback nor
returned facts authorize publication. Before integration, couple the exchange
to the full transaction under the original listener lock, including late
collision checks, receipt and time comparisons and authoritative journal
evidence. Identity provisioning, service containment and live proof remain
separate. Direct offline reconciliation below is unchanged.

## Offline listener exchange

The bundle also stages `evidence.listener_source` as a library only. Run
`bun test platform/cli-core/test/deploy-listener-source.test.ts`. Disposable
copies map synthetic identities onto one UID, so this exercises kernel peer
checks without proving real user separation.

A trusted launcher must supply separate Linux processes with connected
Unix-domain SOCK_SEQPACKET endpoints, distinct pinned static UIDs and one
absolute monotonic deadline within eight seconds. Both
`serve(conn, *, reader, owner, deadline)` and
`read(conn, sha, prepare, commit, *, reader, owner, deadline)` authenticate
the peer and close the endpoint. A supervisor must bound blocking work.

The reader requests one lowercase full SHA. Only the deployment owner opens
`/var/lib/omnislash-ci-deploy` (0700), locks the original lock exclusively
without waiting and checks for competing reservations. It pins the accepted
push and the matching claim and receipt under the owner’s 0750
`/var/lib/omnislash` parent, in private 0700 deploy-claims and deploy-results
directories. Files must be single-link 0600. Both ends validate the three
records in one canonical JSON packet (8192 bytes each, 24576 total).

Trusted local `prepare(copy)` must validate provisional facts and sync
anonymous output before returning exactly True. PRELINK requests a fresh
reservation and pathname check under lock. Only after READY may `commit()`
link without replacement or verify identical replay, sync the file and
directory and return exactly True. FINAL repeats the checks under the same
lock. Only OK permits return of pristine facts. Failure leaves the attempt
unresolved even with visible output. No fallback or retry is permitted.

Completion confers no publication authority. Separate checks do not form an
atomic snapshot. Real identity separation,
journal visibility, containment and integrated publication remain separate work.

## Offline mediated reconciliation

Run `bun test platform/cli-core/test/deploy-mediated.test.ts` on Linux.
The bundle stages `mediated.py` and `reader_input.py` together under
`usr/local/lib/omnislash-deploy/evidence/`
but supplies no caller or launch authority. The supervisor still starts the
direct operator without connected evidence sockets.

The staged library `evidence.mediated.reconcile(sha, *, listener, manager,
reader, owner, recorder, output, now, journal, deadline)` takes ownership of
both connected sockets even on refusal. Supply the channels above, three
distinct static UID pins, a private reader-owned output path, trusted UTC
time and a synthetic journal command. One absolute monotonic deadline must
be in the future and within eight seconds of entry. It bounds success through
cleanup. A supervisor must still enforce termination.

Under the listener lock the reader checks the recorder session against the
receipt and validates journal completion before staging the decision. READY
allows durable commit. Recorder CHECK and OK precede listener FINAL and OK.
The reader rechecks pinned output after that last reply and returns only
`sha`, `runId`, `attempt` and `decision` after cleanup. Any failure returns
`None`. Leave visible output in place. Even identical replay requires a
fresh transaction. Separate acknowledgements cannot prove an atomic snapshot
or authorize publication. No launcher or live journal is connected.

## Offline attempt reconciliation

Run `bun test platform/cli-core/test/deploy-reconcile.test.ts` on Linux.
The suite loads `reconcile.py` in isolated Python processes with temporary
roots and a synthetic journal command. Nothing installs or schedules it.

A trusted caller supplies `reconcile(sha, *, listener, state, manager, output,
owner, recorder, now, journal)` with four distinct private absolute directory
paths, the listener/deploy UID, the separate recorder UID, an aware UTC
datetime and a trusted journalctl-compatible argument vector. Supply the
actual private recorder directory, never a symlink. Keep ancestors trusted,
directories 0700 and single-link files 0600. The output directory belongs to
the caller. The listener lock must already exist. Keep journal access here.
The reader selects exact `_SYSTEMD_UNIT` and `_SYSTEMD_INVOCATION_ID`
matches and independently checks both fields on every returned row.
The query runs from deployment start through the
current second, capped at 30 minutes for the 20-minute unit. It requires clean
EOF within five seconds, 512 rows and 256 KiB, including unrelated messages.

Only an accepted push with matching claim, receipt, normal exit and exactly
one post-sync completion can produce a decision. Retry a null return with
fresh evidence. Leave intents, manual dispatches, legacy files, conflicts
and original records untouched. Never dispatch from this path.

| Decision | Meaning |
| --- | --- |
| verified | Candidate build served and fresh passing smoke recorded |
| stale-pin | Refused a different resolved revision |
| deploy-failed | Controlled refusal or setup failure, including failed checkout rollback |
| smoke-failed | Confirmed candidate failure, restoration unsafe |
| recovery-failed | Confirmed candidate failure, attempted restoration unverified |
| recovery-verified | Candidate failed, distinct previous build served and fresh passing smoke recorded |
| unresolved | Terminal candidate uncertainty such as a runner error or unrecorded pass |

Only verified denotes success. The receipt alone attests the previous SHA.
The private file `<sha>-<runId>-<attempt>.json` contains only sha, runId,
attempt and decision. Consume **only the successful return** after file and
directory sync. Never poll visible files for readiness. After interruption,
repeat reconciliation to validate and re-sync identical bytes. A conflicting
file blocks delivery and needs investigation. Real permissions, journal
delivery, operator handover and any external publication remain separate.

## Inactive isolated reader

The staged supervisor starts the isolated reader. Its fixed command is
`/usr/bin/python3 -I -B /usr/local/lib/omnislash-deploy/evidence/operator.py`
with an empty environment and no script arguments. Trust the isolated
interpreter paths and the root-controlled package parent
`/usr/local/lib/omnislash-deploy` only. Write exactly 40 lowercase ASCII
hex digits followed by LF to stdin and close it. The reader checks at most
42 bytes. The supervisor must enforce a deadline including EOF and bound
both output pipes. The local channel below enforces those limits.

The reader resolves unique local `omnislash` and `omnislash-recorder`
entries directly from `/etc/passwd`. The recorder needs an independently
provisioned dedicated static UID distinct from the reader and deployment
owner, with no local aliases. Root, nobody and 61184 through 65519 are
excluded. Independently verify the service actually owns and uses that
identity before activation. A local entry or file owner cannot prove this.
Activation is blocked. The observed deployment state at `/var/lib/omnislash`
was 0750. `Evidence.root` requires exactly 0700. Both it and the 0700 listener
state belong to `omnislash`. Even with matching modes, discretionary access
controls deny a distinct reader UID access to private records. Read-only
mounts cannot grant that access. The supervisor and operator still use
direct mode. Before activation, prove independent listener and recorder
endpoints for the private inputs within the original eight-second budget.
Do not widen modes or ACLs, change account memberships or grant capabilities.

The output requires a separate pre-existing
reader-owned 0700 `/var/lib/omnislash-deploy-decisions`. Each request uses
current UTC and `/usr/bin/journalctl` for one reconciliation. Accept only
the direct synced bytes on stdout with zero exit and empty stderr. Failure
is silent and nonzero. Never recover a result from a visible file.

The reader has no publisher credentials or network authority. The offline
test in `platform/cli-core/test/deploy-evidence-operator.test.ts` validates
distinct synthetic IDs before mapping both to the test UID. Verify real
cross-user mounts, journal access, output filesystem support, supervision,
publisher integration and handover separately before any live use.

## Inactive local channel

The staged `omnislash-deploy-reader.service` is an offline specification only.
Never install or start it or supply the asserted `/etc/omnislash-reader/approved`.
There is no activation hook. The assertion is an additional guard. The unit
masks publisher configuration, runtime data and intents because the reader
runs as `omnislash-reader` with effective group `omnislash-publisher` for the
socket. Keep both accounts free of supplementary group memberships.
The supervisor still imports `publisher/client.py`. Listener, deployment
and recorder inputs and the checkout remain hidden. Only the pre-existing
socket and decision directories are declared writable.

For this service invocation alone, `SupplementaryGroups=systemd-journal`
gives the verifier supervisor and its children broader read access to
system logs, including unrelated runs. The query filters do not limit
that authority. `ReadOnlyPaths=-/run/log/journal -/var/log/journal` covers
the volatile and persistent stores. Either path may be absent.
`InaccessiblePaths=-/run/systemd/journal` keeps the journal sockets hidden.
Neither the publisher nor CI may access the journals or receive raw logs.

Before any use, the operator must verify the local journal group and its
GID, all four distinct static identities, effective UIDs, GIDs, supplementary
groups and actual permissions inside the sandbox. Prove that
`/usr/bin/journalctl` is trusted and root-controlled, that the verifier has
no journal write authority and that it can read every relevant record
across stores and rotations for the entire query window. This specification
and a successful query cannot prove live completeness. Refuse to proceed
if any evidence is missing or uncertain.

Automatic deployment stays inactive. The existing manual deployment owner
retains sole control pending independent cutover proof. Verify the exact
served candidate SHA and fresh passing smoke for success. Rollback requires
verification of the distinct previous served SHA and fresh passing smoke
before claiming recovery.

From `/`, `/usr/bin/env -i` passes only the manager's absolute filesystem
`NOTIFY_SOCKET` to the isolated Python supervisor. Verify expansion on the
target systemd 257, main PID attribution, actual manager receipt, sandbox
paths and distinct account permissions separately. Local systemd 262 syntax
checks and same-user synthetic tests cannot establish those properties.
The unit allows 5 seconds for startup, 10 seconds of runtime and 2 seconds
for control-group shutdown, with no restart.

The supervisor removes the variable before channel checks. Keep the isolated reader and
publisher environments empty.

For future `Type=notify` ordering, start the publisher once the manager receives
`READY=1`. The supervisor sends one nonblocking Unix datagram after listening
and rechecking the socket inode, owner, group and mode, before accept. Missing,
relative, abstract or unusable targets and full queues fail silently without
retry. Readiness says only that the channel is listening. It proves neither a
decision nor deployment success. Never probe the single connection.
No dispatcher or grants are included.
Require Linux inotify, pidfds, child subreaping and Unix stream peer credentials.

Pre-provision a trusted, reader-owned `/run/omnislash-evidence` with mode
0710, group `omnislash-publisher`, no additional ACLs or default ACLs,
and no other writers or concurrent supervisors. Verify exclusive group
membership and mounts externally. Both processes check local passwd and
group files, four distinct static identities, the publisher's dedicated
primary group and the directory. Each checks the opposite UID with
`SO_PEERCRED` before exchanging data. The supervisor binds a new
`decision.sock` with permissions masked off, sets 0660 before listening
and removes only its own inode. Investigate stale entries externally.

The eight-second monotonic budget includes notification, accept, exact request and EOF,
reader capture and reply. The supervisor drains both pipes concurrently,
requires empty stderr, clean exit and complete stdout, then returns a
two-byte big-endian length and 1–1024 bytes followed by EOF. It terminates
the reader session's process group and reaps adopted children with a
separate 750 ms cleanup allowance. Use external service containment and
a hard deadline for uncatchable death, stuck kernel calls and descendants
outside the group. The offline socket suite uses real kernel credentials
under one UID after checking synthetic accounts. Live separation remains
unverified.

## Offline reader input

For a future isolated child, `reader_input.encode` appends the supervisor's
original absolute monotonic deadline (eight-byte big-endian double) to the
40 lowercase ASCII hex digits and LF. Only the private pipe carries these
49 bytes. The eight seconds start before publisher accept. The parent
must close its write end and enforce termination even during blocked reads
or the EOF probe. The caller retains the input stream.

`reader_input.read` takes both distinct absolute socket paths and all other
configuration from trusted callers. The child connects to each scratch
sequence-packet server itself so both peers see its PID. Reconciliation
still authenticates peers and supplies the only authoritative result.
Refusal or expiry through cleanup returns `None`, even with visible output.

Run `bun test platform/cli-core/test/deploy-reader-input.test.ts` on Linux.
The mediated suite also sends the private frame through a pipe and connects
to two disposable servers under one account. It checks durable output, replay
and refusal after late failures. These tests leave endpoint
ownership, cross-user isolation, journal access and supervisor integration
unverified. No deployed reader or publisher protocol changes.
