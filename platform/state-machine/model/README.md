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

Local runs of `time bash platform/state-machine/model/tlc.sh` with Java 17 and 12 workers gave the following results. Counts cover the role checks. Wall time includes the row lifecycle check (523 generated, 187 distinct) and uses a cached jar.

| Configuration | Generated | Distinct | Total wall time |
|---|---:|---:|---:|
| Original 2×2 | 9,294,001 | 2,513,092 | 171.98 s |
| Only `-lncheck final` | 9,294,001 | 2,513,092 | 168.77 s |
| PR safety + liveness | 2,953,153 + 579,331 | 778,875 + 170,032 | 16.97 s |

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

Each rule has a one-line change that breaks it. Steps are counted after the initial state, with one worker (`-workers 1`), which makes TLC's trace the shortest:

| Change in `RoleRun.tla` | Breaks | Steps |
|---|---|---|
| `TQueue`: replace `Queued(cur["tick"]) # {}` with `FALSE` | `NeverLost` | 15 |
| `DStart`: replace `Take(d)` with `UNCHANGED hold` | `NoSendToEnded` | 8 |
| `Active`: count only `{"open"}` | `OneOpenRun` | 9 |
| `Lapse`: add `FALSE /\` in front | `EventuallyRead` | a loop after 5 |
| `DThread`: replace `lost[cur[d]] = "lost" /\ ~miss[cur[d]]` with `FALSE` | `GoneOnSecondMiss` | 5 |
| `TMiss`: replace `IF miss[n]` with `IF TRUE` | `GoneOnSecondMiss` | 2 |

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
