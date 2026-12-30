---
name: ob-swarm
description: "Opt-in: fan out N parallel workers on slices of one job (or race them on one brief), then return one report. Only when the owner types /ob-swarm or says yes to an architect's suggestion."
disable-model-invocation: true
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-swarm

**Opt-in only**, for when the owner chooses to spend the tokens, such as a week with low usage. Run it only when the owner invokes it by name, or when they say yes to an architect's suggestion. An architect may suggest it only while the week's usage is 15 or more points under pace; see `skills/ob-architect`, Claude usage pacing. No architect, builder or watchdog starts a swarm on its own judgment.

A swarm costs about N times one run. Never use an em dash or an en dash in anything it writes.

## 0. Say the cost, then go

Resolve the workers in step 1 first. Read the weekly pace (`jq '.usageLimits.windows[] | select(.id=="seven_day")' ~/.t3/caches/claudeAgent.json`, weekday share as in `skills/ob-architect`, Claude usage pacing). Before step 2, tell the owner in one line: N, the selected models, and the Claude weekly pace (label it as Claude only). They chose to run it, so go on; if the pace is more than 10 points ahead, say so plainly in that line.

## 1. Frame

1. **Done predicate:** what the swarm returns (a report, a table, a set of findings, one winning artifact).
2. **Shape:** partition the job into slices, race N workers on the same brief, or both. For a race, say up front how the winner is chosen: `first pass`, `rank all` or `best of`.
3. **Workers:** resolve `job.swarm-worker` for general work and `job.swarm-light` for mechanical slices through [model routes](../../../skills/ob-cli/model-routes.md) before announcing cost. Use each route’s configured effort unless the owner explicitly requests an override.
4. **Outputs:** each worker writes to its own place: its own `wt` worktree when it changes code, its own file under `$TMPDIR/swarm-<slug>/` when it reports. When workers measure or verify commits, each brief names the exact SHAs and the method (sample count, what one sample is, order).

## 2. Fan out

Start every worker at once as a T3 delegate (`delegate_task`), so this thread stays free to take messages. Each brief stands alone: goal, scope, its slice or race arm, how to verify, what to report. Reports end in `PASS`, `ISSUES` (every issue it can prove, with evidence) or `BLOCKED`.

The repo's machine rules still apply to every worker: gates through TaskSlash where `taskslash status --json` exits 0 (the client on PATH, else `~/.cargo/bin/taskslash`), browser runs through `ob lease run cpu:browser --` (marketing sites exempt), Chromium only, scratch under `$TMPDIR`. A worker never pushes, opens a PR or merges.

A worker that drops out: go on with N-1 and say so.

## 3. Aggregate

Read every result. A result missing the SHAs or method its brief named is sent back once; a second miss is a gap, and a gap never counts as a pass. For coverage, a slice with no result is a gap. For a race, apply the rule chosen in step 1. Do not paste raw worker output.

## 4. Report

One report: a table of results (slice or arm, verdict, evidence), the issues one line each, the gaps and dropouts, and the race rule when one ran. Work that should ship goes through the normal flow: a ticket, a builder, a PR. Remove the worktrees the swarm made, except any whose code should ship: name each in the report, and remove it once its builder has the code.
