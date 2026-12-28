# The state machine model

TLC checks two TLA+ models here:

- `Spinoff.tla` is the spinoff row lifecycle. It models one row, the commits its branch has past main, its PR and its recorded verdict. Its `Edges` set is `SPINOFF_EDGES` (`../src/spinoff.ts`) written out as triples.
- `RoleRun.tla` is one team role's runs. It models two messages, two deliveries, the tick that ends a run, a person's `ob role end` and one crash. Each T3 call and each store write is its own step, so TLC tries a send at every point of an end.

## Run it

```sh
bunx moon run state-machine:tlc
bash platform/state-machine/model/tlc.sh RoleRun          # safety only
bash platform/state-machine/model/tlc.sh RoleRunLiveness  # PR liveness only
GITHUB_EVENT_NAME=schedule bash platform/state-machine/model/tlc.sh  # daily checks
```

`tlc.sh` fetches `tla2tools.jar` v1.7.4 into `~/.cache/tla` on its first run and checks the file's sha256. It uses the `java` on PATH, and falls back to mise's `temurin-17` when there is none. To use another copy of the jar, set `TLA2TOOLS_JAR`.

### Role run coverage

With no arguments, the script checks `Spinoff` and runs two configurations of `RoleRun.tla`. Explicit arguments select configurations by name, even on a schedule.

- `RoleRun.cfg` checks all five invariants with two messages and two deliveries. Renaming either pair or both together preserves every transition and invariant. TLC checks one representative of each group of equivalent states. Some states are unchanged by a swap, so symmetry alone leaves 919,541 distinct states. `SafetyView` also ignores the previous end reason while the tick is idle. No invariant reads it, and `TDue` writes a new reason before `TInbox` or `TEnd` can read it.
- `RoleRunLiveness.cfg` checks the invariants and `EventuallyRead` with one message and two deliveries. PRs cover competing deliveries, a crash and a hold that lapses, but cannot catch a liveness failure that requires two messages.
- Daily runs substitute `RoleRunLivenessFull.cfg` for the smaller liveness check to cover both messages and both deliveries. Run it alone with `bash platform/state-machine/model/tlc.sh RoleRunLivenessFull`.

Both liveness checks include fairness and leave symmetry off because merging states can change which cycles TLC sees. `-lncheck final` checks liveness once after the search finishes.

### Focused RoleRun checks

Use these selectors individually to isolate a failure. All three extend the same
`RoleRun` module through `RoleRunSlices.tla`, start at `Init`, keep `Hold` and
`Recheck` on and check `TypeOK`. None uses symmetry or a view.

| Selector | Messages / deliveries / runs / crashes | Other checks | Boundary |
|---|---|---|---|
| `RoleRunLifecycle` | 1 / 2 / 3 / 1 | `OneOpenRun` | Two deliveries can compete with tick and person rotation. A crash can leave a launching run. Threads stay known. |
| `RoleRunDelivery` | 2 / 2 / 2 / 0 | `NeverLost`, `NoSendToEnded` | Two messages can race an end and successor launch. Threads stay known and actors cannot crash. |
| `RoleRunRecovery` | 1 / 1 / 3 / 1 | `GoneOnSecondMiss`, `EventuallyRead` | Full `Next` and `Fair`, including thread loss and return, crash and hold expiry. No competing delivery or second message. |

The two safety checks require `UNCHANGED lost` on each `Next` step. Only
`Vanish` and `Return` change that field. This leaves stores, turns, both
rotations and the full delivery protocol in place without assuming fairness.
Recovery inherits the same weak fairness for rotations, delivery, turns,
tick and person completion and expiry, and strong fairness for clearing a
launch, as both combined progress checks.

These bounded examples cannot establish parity for unrestricted interleavings.
Keep the combined PR and daily checks above, including PR safety for unread
mail at handoff. The selectors are opt-in. Revert this change to remove them.

### Local TLC comparison

On 23 December 2026, one run per command on the same Ryzen 5 5600X used
Temurin 17.0.21.1, 12 workers (`auto`) and the cached, checksum-verified
1.7.4 jar. The baseline is the tuned runner at `cb389b8d`. Each selector
starts a fresh JVM. Times include the shell and JVM startup. Use Bash from
the repository root with Java 17 on PATH and `TLA2TOOLS_JAR` unset.

```bash
model=platform/state-machine/model
base=$(mktemp -d)
git archive cb389b8d "$model" | tar -x -C "$base"
bash "$model/tlc.sh" Spinoff  # warm the jar cache
time bash "$base/$model/tlc.sh"
time GITHUB_EVENT_NAME=schedule bash "$model/tlc.sh"
for check in Spinoff RoleRun RoleRunLiveness RoleRunLivenessFull \
             RoleRunLifecycle RoleRunDelivery RoleRunRecovery; do
  time bash "$model/tlc.sh" "$check"
done
time bash "$model/tlc.sh"
```

| Command or sum | Generated | Distinct | Wall time |
|---|---:|---:|---:|
| Tuned PR default at `cb389b8d` | 3,533,007 | 949,094 | 17.514 s |
| PR default with selectors available | 3,533,007 | 949,094 | 17.032 s |
| Scheduled default | 12,247,677 | 3,292,154 | 176.177 s |
| `Spinoff` | 523 | 187 | 0.672 s |
| `RoleRun` | 2,953,153 | 778,875 | 6.512 s |
| `RoleRunLiveness` | 579,331 | 170,032 | 10.152 s |
| `RoleRunLivenessFull` | 9,294,001 | 2,513,092 | 173.003 s |
| `RoleRunLifecycle` | 25,414 | 9,562 | 1.148 s |
| `RoleRunDelivery` | 16,836 | 6,750 | 0.950 s |
| `RoleRunRecovery` | 424,603 | 126,691 | 7.062 s |
| Three focused runs summed | 466,853 | 143,003 | 9.160 s |

Default totals include `Spinoff`. Counts sum the separate graphs without
deduplicating states across checks. The PR workload is unchanged, so the
small timing difference in a single sample gives no evidence of a speedup.
The scheduled temporal pass overlapped one-worker mutation tests briefly.
The standalone full run and both PR runs ran separately.

## What keeps it honest

- `../test/tla-parity.test.ts` runs in `state-machine:test` and fails when `Spinoff.tla`'s `Edges`, `States` or `Events` differ from the machine. An edge added in `spinoff.ts` therefore fails the gate until the model has the same edge.
- `RoleRun.tla` leaves out the tick's planned-step wake (`role next`) on purpose. The wake only stores one inbox message and hands it to the same delivery, and the model's `Store(m)` step already stores a message at any point, before or during an end. Which runs a step was sent to decides only whether a later tick stores another message, which no rule here reads.
- `RoleRun.tla` has no parity test: its steps are code, not a table. Change it with `apps/cli/src/role-hold.ts`, `role-deliver.ts`, `role-end.ts` and `commands/role.ts`; `platform/cli-core/test/role-end.test.ts` runs the two breaks it found on the real functions.
- CI's `tla` job runs both models on every PR. A lifecycle change that breaks one of the rules fails that job and prints TLC's shortest trace.

## The spinoff rules

| Rule | Kind | What it says |
|---|---|---|
| `HandedOffHasPR` | invariant | A handed-off row has an open PR, unless its branch has no commit past main (a scan or measurement run). |
| `VerdictFresh` | invariant | A recorded verdict judges the current round of work. A send-back, resume or reopen clears it. |
| `FailedTerminal` | property | Once a row has failed, it stays failed. |
| `MergedLeavesByReopen` | property | A landed row leaves only by `reopen`, back to building. |

To check that the model catches real breaks, delete the handoff's PR guard: TLC then breaks `HandedOffHasPR` in 5 steps. Keep a send-back's verdict instead of clearing it, and TLC breaks `VerdictFresh` in 6.

## The role run rules

| Rule | Kind | What it says |
|---|---|---|
| `TypeOK` | invariant | Run, message and actor state stays within the model's bounds. |
| `GoneOnSecondMiss` | invariant | A run ended as gone after a refused read already had a recorded miss. |
| `NeverLost` | invariant | A message marked read was listed in a start brief, was taken by a turn of a run that was open then, or is still queued in an open run's unsettled thread. |
| `NoSendToEnded` | invariant | No message is sent into a run that has ended or whose thread is settled. |
| `OneOpenRun` | invariant | A role has at most one run that is launching or open. |
| `EventuallyRead` | property | A stored message is read in the end. |

Two constants in `RoleRun.cfg` switch off the guards: `Hold` (the lease both sides take) and `Recheck` (the tick's second look before it settles). With both `FALSE` the model is the code as it was before them, and with one message, one delivery, no person and no crash TLC breaks `NeverLost` in 11 steps and `NoSendToEnded` in 10. With only `Hold` off it breaks `NoSendToEnded` in 8 steps, and with only `Recheck` off `NeverLost` in 12.

A change can break multiple rules. With `Hold` off or `DStart` skipping the hold, TLC can report `GoneOnSecondMiss` first. To see the send failure in isolation, temporarily omit that invariant from `RoleRun.cfg`.

### Reproduce the focused failures

From the repository root, make a fresh disposable copy for each row. Apply
just the indicated edit in `RoleRun.tla` there. For example, the last row
uses the existing combined PR safety selector with both reductions intact.

```sh
model=platform/state-machine/model
copy=$(mktemp -d)
cp "$model"/*.tla "$model"/*.cfg "$model/tlc.sh" "$copy/"
sed -i 's/-workers auto/-workers 1/' "$copy/tlc.sh"
sed -i 's/got \\cup Unread$/got/' "$copy/RoleRun.tla"
bash "$copy/tlc.sh" RoleRun
```

For the other rows, replace the second `sed` with the edit below and pass
the listed selector. Count transitions after `Init`. TLC labels the two
safety slices' steps `KnownThreadNext`, so follow the actor's `pc` and the
changed fields to identify each action.

| Edit in `RoleRun.tla` | Selector | Failure and observed trace |
|---|---|---|
| `Active` counts only `{"open"}` | `RoleRunLifecycle` | `OneOpenRun` (9). Store, start, open, mark, crash, lapse, start, open, mark. Two runs are launching. |
| In `TQueue` replace `Queued(cur["tick"]) # {}` with `FALSE` | `RoleRunDelivery` | `NeverLost` (15). The tick requests a note after the delivery lists mail. The turn ends, delivery queues and marks the message read, then the tick settles with the message still queued. |
| In `DStart` replace `Take(d)` with `UNCHANGED hold` | `RoleRunDelivery` | `NoSendToEnded` (8). Store, start, open, thread, list, person starts and settles, then delivery sends. |
| In `DThread` replace `lost[cur[d]] = "lost" /\ ~miss[cur[d]]` with `FALSE` | `RoleRunRecovery` | `GoneOnSecondMiss` (5). Vanish, store, start, open, thread ends the run on the first miss. |
| In `TMiss` replace `IF miss[n]` with `IF TRUE` | `RoleRunRecovery` | `GoneOnSecondMiss` (2). Vanish, then the tick ends the run on the first miss. |
| Prefix the body of `Lapse` with `FALSE /\` | `RoleRunRecovery` | `EventuallyRead`. See the cycle below. |
| In `Successor` replace `got \cup Unread` with `got`, keeping `read' = stored` | `RoleRun` | `NeverLost` (6). Store, PStart, PSettle, PEnd, Handoff, Successor. At handoff `stored = {m1}` and `read = {}`. Successor sets `read = {m1}` with `got = dropped = {}` and `queue[m1] = 0`. |

With expiry disabled, TLC reported `Store → PStart → TDue → Vanish →
Crash(person) → Return` followed by `TurnEnds → TTake → TDue` back to
state 7 (after `Return`). Throughout the cycle `hold = "lapsing"`,
`stored = {m1}` and `read = {}`. Delivery cannot acquire the hold.
Weak fairness for the disabled `Lapse` action cannot force it to run.
TLC may choose another fair cycle.

### What the role run model assumes

- T3 settles a thread that has a queued message, and still starts a turn on that message later. That turn belongs to an ended run, so `NeverLost` counts the message as lost.
- A live holder never outlasts the hold's 5 minutes: the hold lapses only after a crash. The code beats it before each send and settle and stops when it is lost. Let it lapse under a live holder and TLC breaks `NoSendToEnded` in 9 steps.
- Deliveries and the tick keep coming, turns end, and a person clears a launch that died. `EventuallyRead` needs all three.
- A message that a person's `ob role end` leaves in the queue is that person's choice, not a loss.
- A message queued on a thread T3 stops knowing goes with that thread. That is T3's loss, so `Vanish` moves it to `dropped` and `NeverLost` does not count it.
- The model folds the 10-minute grace between two misses into one step: a recorded miss ends the run on the next refused read. `missStep` in `apps/cli/src/role-run.ts` keeps the grace, and the role tests cover it.
- The last run never ends or crashes, so the bound on runs does not look like a lost message.
- A thread T3 no longer knows is modelled as settled. `context` also stands for an idle end under the night lock, since neither looks at unread messages.
- The tick's first check and its note request are one step. Both come before the hold, and the second look repeats the check.

## Not modelled

- The ticket lease and the close. Those are in the OS-104 spike's model (OS-109, OS-110).
- The send-back restore. It undoes a send-back the builder could not be told about, so it puts the row back where it was.
- Races inside one guarded `UPDATE`. Each step of the model is atomic, as `moveSpinoff`'s `WHERE status = <read>` is.
- The overrides around the PR guard: a spike hands off without one (it commits no code), and `--ci-unchecked '<why>'` records a reason and skips the CI read. The model's `HandedOffHasPR` is the rule for a build that uses neither.
- The guards' code. The parity test checks the spinoff edges, states and events; that `noPr` and the verdict clear are wired in is pinned by `platform/cli-coord/test/spinoff-lifecycle-os211.test.ts` and `handoff-ci-2044.test.ts`.
- Timing.

For the role runs:

- Sends that bypass `deliverToRole`: the CI notifier and the good-night broadcast queue straight into a thread.
- A thread settled by hand in T3.
- A run on another machine's T3, and the scheduled jobs' own claims.
- T3's dedup on request ids. A resend after a crash counts as a second send.
- `ob role start` with an empty inbox, and adopting a thread, as actors of their own. Both take the same hold.
