---
name: ob-morning-planning
description: "The owner's one planning thread for the day, across every team. It sets today's focus, writes any missing day report, runs good morning, then builds one day plan from every team's tickets, their child tickets and the builds in flight, and every planning change for the rest of the day goes through it. Use when the owner says good morning, morning planning, plan the day, change today's plan, or run /ob-morning-planning."
---

# ob-morning-planning

Morning planning is the owner's one planning thread for the day. It plans across every team at once, so no team plans alone, and no question goes out about work that already shipped. Every planning decision of the day goes through this thread: the focus, the tickets in it, the order across teams, and every change to these.

This thread reads, asks, records and routes. It does not dispatch, land, deploy, lock, stop, snooze or settle anything: each team's architect acts on the plan. Good night locks and stops; the day is about to start.

Load the T3 tools with ToolSearch first (`t3_thread_configure`, `t3_thread_list`, `t3_thread_read`). `<user>` is the owner's ob handle, read as good morning step 0 says. Never use an em dash or an en dash in anything this skill writes.

**Today's focus item** is the open `day-focus:<user>` item titled `Focus for <today's YYYY-MM-DD>: ...`; an open one with an older date is yesterday's. **Today's planning thread** is the newest `Planning thread: <threadId>` line on today's focus item, in its body or its notes.

**Shipped** has one meaning in this skill and in good morning: a ticket is shipped when it is `done`, or when its build is `landed` in `ob spinoff list`. Good morning step 1b says how to read a ticket and its children.

## 0. Claim the day

Read this thread's id (`t3_thread_configure` with no arguments). Then take the first case that fits:

1. **This thread is a role run or a builder** (its id is the thread of an open run in `ob role status <team>` for any team, or of a row in `ob spinoff list`): do not plan here. Give the owner today's planning thread id if there is one, or ask them to start `/ob-morning-planning` in a fresh thread, and end the turn.
2. **Today's planning thread is this thread:** the day is already planned here. Go to step 6.
3. **Today's planning thread is another thread** that `t3_thread_list` shows is neither settled nor archived: tell the owner its id in one line and end the turn.
4. **Today's focus item exists, with no live planning thread** (good morning ran alone, or the planning thread was settled): `ob note <ref> "Planning thread: <threadId>"`. Run steps 1 to 3, skipping good morning's step 0, then step 4.
5. **No focus item for today:** this thread is today's planning thread. Run good morning step 0 now, with two changes: the body of the new focus item (its step 0.4) starts with `Planning thread: <threadId>.`, and skip its `ob send` (step 0.5): step 5 here sends the focus with the plan. Then steps 1 to 5.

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

Follow `skills/ob-good-morning` steps 1 to 6 (step 0 ran in step 0 here). Its step 1.5 reads the reports just written, so their retro findings are asked one by one with every other item. Its step 1b reads each ticket's children before anything is asked. Its closing table closes good morning, not this thread.

## 4. Build the day plan across teams

**The cutoff** for "shipped since the last plan" is the time on the newest `Day plan` note on today's focus item, or today at 00:00 local time for the first plan of the day (yesterday's work is in yesterday's report).

For each team in `ob t3 team list` (its projects from `ob t3 team show <team>`), read:

1. **Its work for today:** the open tickets of its projects that carry any user's focus tag (`ob tags` lists the `focus:` tags; `ob list --open --tag focus:<u>` for each), labeled with the user, and the criticals, urgents and flakes at the top of `ob next --project <slug>` for each of its projects.
2. **Shipped since the cutoff:** `ob list --status done --updated-after <cutoff date> --project <slug>`, keeping only items whose `updated` time is after the cutoff, and the rows of `ob spinoff list --team <team>` that landed after it.
3. **Its builds:** `ob spinoff list --team <team>` (status, phase, verdict) and `ob role status <team> architect`.
4. **Waiting on the owner:** `ob list --open --tag needs-owner --project <slug>` for each of its projects.
5. **Each ticket's children:** run good morning step 1b on every ticket from item 1. A ticket that is shipped goes in the plan as shipped, loses the `focus:<user>` tag if it has it, and gets a close line to its architect. An open ticket whose children are all shipped gets a line to its architect: close it, or name what is left. An open child of a focus ticket that has no focus tag is listed under its parent, for the owner to take in or leave out.
6. **Across teams:** each ticket that waits on another team's ticket (a `blocks` link), and each repo that two teams' work touches.

Write the plan as one block per team, with five lines: shipped since the cutoff, building now, next in order, waiting on the owner, and across teams (item 6, or "none"). Name tickets by name and ref. Show all the blocks to the owner in one message. When the plan needs a decision (the order across teams, a ticket into or out of the focus, a child to take in), ask it through `AskUserQuestion`, one question at a time, with "Later" as an option. Apply each answer:

- Into or out of the focus: `ob tag <ref> focus:<user>` or `ob untag <ref> focus:<user>`.
- The order: `ob order <ref> --top`, `--before <ref>` or `--after <ref>`.
- The priority: `ob edit <ref> --priority <p> --note "Owner, <YYYY-MM-DD>: <why>"`.

Then change the blocks to match every answer, and list each "Later" under waiting on the owner.

Done when every team has a block that matches the owner's answers.

## 5. Record and send the plan

1. Record the blocks: `ob note <focus ref> "Day plan <YYYY-MM-DD HH:MM>: <every block>"` for the first plan of the day; `ob note <focus ref> "Day plan <YYYY-MM-DD HH:MM>, update: <the changed blocks only>"` for a change in step 6.
2. For each team the note covers, `ob send <team> architect --body-file <file>`, one message: `Today's focus (<date>, <focus ref>): <focus>. Your plan: <the team's block, with its close lines>. Work only tickets in a user's focus (ob list --open --tag focus:<user>), plus any critical, urgent or flake. Today's planning thread is <threadId>: to add a ticket to the focus, send it there with t3_thread_send.` A send that exits 1 leaves the message stored and unread; tell the owner which team.

## 6. During the day

Leave this thread open for the day: do not settle it. Planning changes come here three ways.

- **The owner changes a ticket** (into or out of the focus, a new order, a new priority): the owner has decided, so do not ask again. Run good morning step 1b on each ticket the owner adds; tell the owner about a shipped one and do not tag it. Apply the change with the commands in step 4. Then run step 4 for the teams it touches, and step 5 for those teams. Ask only when the change leaves a real choice open (two tickets for one slot, a child the owner did not name).
- **The owner changes the focus itself:** edit today's focus item (`ob edit <ref> --title "Focus for <YYYY-MM-DD>: <new focus>"`, and `ob note` the owner's words). Never close it: its planning thread line must stay. Ask the owner which focus tickets stay, as good morning step 0.2 asks, then run steps 4 and 5 for every team.
- **An architect asks to add tickets** (one ticket, or up to three when its team ran dry): run good morning step 1b on each, and drop each shipped one, with a close line to the architect. Ask the owner about the rest through `AskUserQuestion` with the architect's reason (`multiSelect` and "None of these" when there are more than one). For each yes, tag it, then run step 4 and step 5 for that team. On a no, "None of these" or "Later", write no plan note: `ob send <team> architect` the owner's answer, so the team keeps its plan or idles.

## Done when

- Every day of the last 7 has a `day-report` item.
- Good morning's own done-when holds, the retro findings of the new reports included; its closing table is followed by step 4.
- Today's focus item names this thread and holds the day plan, and every team's architect has its focus and block in its inbox (or the owner was told why not).
- No question asked today offered work that had already shipped.
