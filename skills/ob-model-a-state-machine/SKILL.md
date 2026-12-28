---
name: ob-model-a-state-machine
description: "Model a state machine in TLA+ and let TLC (the TLA+ model checker) find the shortest event path that breaks each rule, before or while changing it. Use when a ticket changes a lifecycle (a status column and its allowed moves, a lease, a handoff or close sequence, a queue claim), when a bug looks like two actors interleaving, or when asked to check a state machine, find race paths or model check something."
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-model-a-state-machine

It earns its place by finding something real. A 96 line model of the spinoff row and its ticket lease found three real breaks in 4 to 5 steps each (a second live row, a builder acting on a lease already taken, a handoff with no PR), every TLC run under 2 seconds. Tests had not reached any of them, because each needs two actors interleaving in an order nobody wrote a test for.

Never use an em dash or an en dash in anything this skill writes.

## When it pays

- A status column with a transition table (`SPINOFF_TRANSITIONS`), leases with a TTL, a claim and release, a handoff, close or reopen.
- A bug report shaped like "it only happens when X and Y overlap".
- Not for pure functions, UI, or a flow with one actor and no shared state: a test is cheaper there.

## Steps

1. **Read the real machine, not the docs.** Find every writer of the state: the transition table, the guarded update (`WHERE status IN (...)`), each command that moves it, and each lease call (acquire, release, heartbeat, sweep, expiry). Note `file:line` for each; every action in the model cites one in a `\*` comment.
2. **Write the rules first**, each with a name, as an `INVARIANT`, or as a `PROPERTY` when it is about a move (a terminal state is terminal): one state per row, no two live rows on one key, a lease has one unexpired holder, no actor acts after its lease was taken, a terminal state is terminal, an outside fact (ticket closed, PR open) matches the state. Say which hold by construction (one column, one atomic statement) and keep them as sanity checks.
3. **Model it small.** One TLA+ module under about 200 lines: one variable per piece of state, one action per writer, time as an abstract tick that can expire a lease whose holder did not heartbeat, and each actor's local belief ("I hold it") separate from the store's truth, since that gap is where collisions live. Bounds: two of each thing (tickets, repos, sessions) is usually enough; one ticket runs fastest and finds most traces.
4. **Run TLC once per rule** (breadth first, so a break stops at its shortest trace). Java comes through mise, TLC is the `tla2tools.jar` release from github.com/tlaplus/tlaplus, no system packages:
   `mise exec java@temurin-17 -- java -Djava.io.tmpdir="$TMPDIR" -cp tla2tools.jar tlc2.TLC -deadlock -workers 1 -config <inv>.cfg Model.tla`
   A run over 5 minutes logs to `~/.cache/task-logs/` with a heartbeat each minute. `platform/state-machine/model/tlc.sh` in OmniSlash is the runner to copy: it fetches the jar, checks its sha256 and falls back to mise when there is no `java` on PATH.
5. **Read every breaking trace against the code.** Rewrite TLC's trace as numbered plain steps, then for each step find the `file:line` that allows it or would prevent it. A trace the code prevents means the model is wrong: fix the model and rerun. A trace the code allows is real: file it (`ob add`) with the steps and lines. A trace that is real but by design means the rule was wrong: say so and drop or restate the invariant.
6. **Say what the model leaves out**, such as real timing and clock skew, delivery between processes, races below one database statement, and anything outside the bounds.
7. **Keep the model** beside the code it describes when it found something, and rerun it when the transition table or lease code changes.

## Where the first ones are

`platform/state-machine/model/` in OmniSlash: `Spinoff.tla` (the spinoff row) and `RoleRun.tla` (a team role's runs), their configs, `tlc.sh`, and a README with the rules, the changes that break each one and what is not modelled. `bunx moon run state-machine:tlc` runs both. Read them before writing a new one.
