---
name: ob-morning-planning
description: "The owner's one planning thread for the day, across every team. It writes any missing day report, runs good morning, then builds one day plan from every team's tickets, their child tickets and the builds in flight, and every planning change for the rest of the day goes through it. Use when the owner says morning planning, plan the day, good morning, change today's plan, or run /ob-morning-planning."
---

# ob-morning-planning

Morning planning is the owner's one planning thread for the day. It plans across every team at once, so no team plans alone, and no question goes out about work that already shipped. Every planning decision of the day goes through this thread: the focus, the tickets in it, the order across teams, and every change to these.

This thread reads, asks, records and routes. It does not dispatch, land, deploy, lock, stop, snooze or settle anything: each team's architect acts on the plan. Good night locks and stops; the day is about to start.

Never use an em dash or an en dash in anything this skill writes.

## 0. Claim the day

Read this thread's id (`t3_thread_configure` with no arguments). Read today's focus item (`ob list --open --tag day-focus:<user>`) when there is one. If its notes name a `Planning thread:` that is not this thread and is not settled or archived, that thread is today's planning thread: tell the owner its link in one line and end the turn. Otherwise this thread is today's planning thread, and step 4 records its id.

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

Follow `skills/ob-good-morning` from its step 0. Its step 0 sets today's focus, and its step 1.5 reads the reports just written, so their retro findings are asked one by one with every other item. Its step 1.6 reads each ticket's child tickets before an item is asked.

## 4. Build the day plan across teams

For each team in `ob t3 team list` (its projects from `ob t3 team show <team>`):

1. **Its work for today:** its tickets tagged `focus:<user>` (`ob list --open --tag focus:<user>`), and the criticals, urgents and flakes at the top of `ob next --project <slug>` for each of its projects.
2. **Its builds:** `ob spinoff list --team <team>` (status, phase, verdict) and `ob role status <team> architect`.
3. **Each ticket's children and states.** For every ticket on the plan, `ob show <ref>`, then `ob show <id>` for each `<- spun_off_from` and `<- supersedes` link on it. A child that is `done`, or whose build is `landed`, is shipped. A ticket all of whose work shipped is planned as shipped, never as a question and never as a build. A done parent with open children is planned by its open children.
4. **Across teams:** each ticket that waits on another team's ticket (a `blocks` link), and each repo that two teams' work touches.

Write the plan as one block per team: shipped since the last plan, building now, next in order, and waiting on the owner (refs and names). Show it to the owner in one message. When the plan needs a decision (the order across teams, a ticket into or out of the focus), ask it through `AskUserQuestion`, one question at a time. On a yes, change the tags (`ob tag` / `ob untag <ref> focus:<user>`) and the order (`ob order`).

Done when every team has a plan block and every decision in it has the owner's answer or a "Later".

## 5. Record and send the plan

1. `ob note <day-focus ref> "Planning thread: <threadId>. Day plan <YYYY-MM-DD>: <the plan>"`.
2. For each team, `ob send <team> architect --body-file <file>`: `Today's plan (<date>, <day-focus ref>): <the team's block>. Planning changes today go through the planning thread <threadId>: the owner decides them there. Note each ticket you add to the focus on <day-focus ref>.` A send that exits 1 leaves the message stored and unread; say so to the owner.

## 6. During the day

Leave this thread open for the day: do not settle it. When the owner brings a planning change here (a ticket into or out of the focus, a new order, a new priority, a new team's work), do step 4 again for the teams it touches, children included, ask the change, then step 5 for those teams with a new note. A thread that is not the planning thread and gets a planning request from the owner answers with the planning thread's link (from the `day-focus` item) and does not plan.

## Done when

- Every day of the last 7 has a `day-report` item.
- Good morning's own done-when holds, the retro findings of the new reports included.
- The `day-focus` item names this thread and holds the day plan, and every team's architect has its block in its inbox (or the owner was told why not).
- No question asked today was about work that had already shipped.
