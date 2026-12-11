---
name: ob-morning-planning
description: "The owner's one planning thread for the day, across every team. It writes any missing day report, runs good morning, then builds one day plan from every team's tickets, their child tickets and the builds in flight, and every planning change for the rest of the day goes through it. Use when the owner says good morning, morning planning, plan the day, change today's plan, or run /ob-morning-planning."
---

# ob-morning-planning

Morning planning is the owner's one planning thread for the day. It plans across every team at once, so no team plans alone, and no question goes out about work that already shipped. Every planning decision of the day goes through this thread: the focus, the tickets in it, the order across teams, and every change to these.

This thread reads, asks, records and routes. It does not dispatch, land, deploy, lock, stop, snooze or settle anything: each team's architect acts on the plan. Good night locks and stops; the day is about to start.

Run it in a fresh thread, never in a team's architect thread or a builder thread: it stays open all day and speaks for every team. Load the T3 tools with ToolSearch first (`t3_thread_configure`, `t3_thread_list`, `t3_thread_read`). `<user>` is the owner's ob handle, read as good morning step 0 says.

Never use an em dash or an en dash in anything this skill writes.

## 0. Claim the day

Read this thread's id (`t3_thread_configure` with no arguments). Look for today's focus item: an open `day-focus:<user>` item titled `Focus for <today's YYYY-MM-DD>: ...`. An open item with an older date is yesterday's; good morning closes it in step 3.

- **Today's item names this thread** in a `Planning thread:` note: the day is already planned here. Go to step 6.
- **Today's item names another thread** that `t3_thread_list` shows is neither settled nor archived: that thread is today's planning thread. Tell the owner its id in one line (`ob show <day-focus ref>` holds it) and end the turn.
- **Otherwise** this thread is today's planning thread. Go on to step 1; step 5 records its id.

## 1. Find the missing days

`ob list --tag day-report --by created --limit 10` lists the saved reports, titled `Day report <YYYY-MM-DD>`. Every day from the newest report's day up to yesterday that has no report is a **missing day**. Good night writes the report, so a night the agents kept working leaves a missing day. Cap it at the last 7 days; name any older gap in the digest and leave it.

Done when you hold the list of missing days, which may be empty.

## 2. Write each missing day's report

For each missing day, oldest first, follow `skills/ob-good-night` step 6 (The day report) for that day, with these changes, and nothing else from good night:

- **The window** is that day, 00:00 to 24:00 local time. Usage: `ob usage day --since <day>T00:00 --until <next day>T00:00`. Shipped: `ob list --status done --updated-after <day>`, keeping only items whose `updated` date is that day; `gh pr list --state merged --search "merged:<day>"`.
- **In flight** is what was still running at the end of that day: the `ob spinoff list` rows still `building` and the open `needs-owner` tickets.
- **The retro has one more source:** no one stopped the agents, so read each architect thread's messages from that day (`t3_thread_read`, `limit: 60`, `maxCharsPerItem: 8000`) for what slowed it down: a question repeated across watchdog ticks, a stalled builder, a failed send. Still at most five findings, each with its evidence and one proposed change.
- **Save it** as good night does (`ob add "Day report <YYYY-MM-DD>" ... --tag day-report`), then close it at once (`ob close <ref> --note "day report, written by morning planning"`): there is no lock to wait for.

Done when every missing day has a closed `day-report` item.

## 3. Run good morning

Follow `skills/ob-good-morning` from its step 0 to its step 6, with one change: skip the `ob send` of its step 0.5. Step 5 here sends each team its focus and its plan in one message, after the plan is final, so no architect dispatches work the plan is about to drop or move. Good morning's step 1b reads each ticket's child tickets before anything is asked, and its closing table closes good morning, not this thread.

## 4. Build the day plan across teams

"The last plan" is the newest `Day plan` note on today's `day-focus` item; for the first plan of the day it is the newest `day-report` item's day.

For each team in `ob t3 team list` (its projects from `ob t3 team show <team>`):

1. **Its work for today:** its open tickets tagged `focus:<user>` (`ob list --open --tag focus:<user>`), and the criticals, urgents and flakes at the top of `ob next --project <slug>` for each of its projects.
2. **Shipped since the last plan:** `ob list --status done --updated-after <the last plan's date> --project <slug>` for each of its projects, and the `landed` rows of `ob spinoff list --team <team>`.
3. **Its builds:** `ob spinoff list --team <team>` (status, phase, verdict) and `ob role status <team> architect`.
4. **Each ticket's children and states:** run good morning's step 1b on every ticket from item 1. A focus ticket all of whose work shipped loses its tag (`ob untag <ref> focus:<user>`) and goes in the plan as shipped, with a line to its architect to close it. An open child of a focus ticket that does not carry the tag is listed under its parent, for the owner to take in or leave out.
5. **Across teams:** each ticket that waits on another team's ticket (a `blocks` link), and each repo that two teams' work touches.

Write the plan as one block per team, with five lines: shipped since the last plan, building now, next in order, waiting on the owner, and across teams (item 5, or "none"). Name tickets by name and ref. Show all the blocks to the owner in one message. When the plan needs a decision (the order across teams, a ticket into or out of the focus), ask it through `AskUserQuestion`, one question at a time, with "Later" as an option. On a yes:

- Into or out of the focus: `ob tag <ref> focus:<user>` or `ob untag <ref> focus:<user>`.
- The order: `ob order <ref> --top`, `--before <ref>` or `--after <ref>`.
- The priority: `ob edit <ref> --priority <p> --note "Owner, <YYYY-MM-DD>: <why>"`.

Done when every team has a plan block and every decision in it has the owner's answer or a "Later".

## 5. Record and send the plan

1. On the first plan of the day: `ob note <day-focus ref> "Planning thread: <threadId>. Day plan <YYYY-MM-DD>: <every block>"`. On a later change (step 6): `ob note <day-focus ref> "Day plan update <YYYY-MM-DD HH:MM>: <the changed blocks only>"`.
2. For each team the note covers, `ob send <team> architect --body-file <file>`, one message: `Today's focus (<date>, <day-focus ref>): <focus>. Your plan: <the team's block>. Work only tickets in a user's focus (this one: ob list --open --tag focus:<user>), plus any critical, urgent or flake. Today's planning thread is <threadId>: to add a ticket to the focus, send it there (t3_thread_send), not to the owner.` A send that exits 1 leaves the message stored and unread; tell the owner which team.

## 6. During the day

Leave this thread open for the day: do not settle it. Planning changes come here two ways:

- **From the owner** (a ticket into or out of the focus, a new order, a new priority, another team's work): the owner has decided, so do not ask again. Run step 4 for the teams it touches, children included, apply the change with the commands in step 4, then step 5 for those teams. Ask only when the change leaves a real choice open (two tickets fight for one slot, a child the owner did not name).
- **From an architect** (a message asking to add a ticket to the focus): run step 1b of good morning on that ticket, ask the owner through `AskUserQuestion` with the architect's reason, then apply the answer and run step 5 for that team.

## Done when

- Every day of the last 7 has a `day-report` item.
- Good morning's own done-when holds, the retro findings of the new reports included; its closing table is followed by this skill's step 4.
- Today's `day-focus` item names this thread and holds the day plan, and every team's architect has its focus and block in its inbox (or the owner was told why not).
- No question asked today offered work that had already shipped.
