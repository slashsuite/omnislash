---
name: ob-morning-planning
description: "Start the owner's day when the night before had no good night: writes the missing day report with its retro for each day that has none, then runs good morning, so the retro findings are asked with everything else. Use when the owner says morning planning, plan the day, or run /ob-morning-planning, or on a good morning after a night the agents kept working."
---

# ob-morning-planning

Good night writes the day report (what shipped, the token usage, a retro) that good morning asks the retro findings from. On a night the agents keep working, good night never runs, so that day has no report and its retro is lost. Morning planning writes the missing reports first, then runs good morning on top of them.

Like good morning, this thread reads, asks and routes. It does not lock, stop, snooze or settle anything: that is good night's job, and the day is about to start.

Never use an em dash or an en dash in anything this skill writes.

## 1. Find the missing days

`ob list --tag day-report --by created --limit 10` lists the saved reports, titled `Day report <YYYY-MM-DD>`. Every day from the newest report's day up to yesterday that has no report is a **missing day**. Cap it at the last 7 days; name any older gap in the digest and leave it.

Done when you hold the list of missing days, which may be empty.

## 2. Write each missing day's report

For each missing day, oldest first, follow `skills/ob-good-night` step 6 (The day report) for that day, with these changes, and nothing else from good night:

- **The window** is that day, 00:00 to 24:00 local time. Usage: `ob usage day --since <day>T00:00 --until <next day>T00:00`. Shipped: `ob list --status done --updated-after <day>`, keeping only items whose `updated` date is that day; `gh pr list --state merged --search "merged:<day>"`.
- **In flight** is what was still running at the end of that day: the `ob spinoff list` rows still `building` and the open `needs-owner` tickets.
- **The retro has one more source:** no one stopped the agents, so read each architect thread's messages from that day (`t3_thread_read`, `limit: 60`, `maxCharsPerItem: 8000`) for what slowed it down: a question repeated across watchdog ticks, a stalled builder, a failed send. Still at most five findings, each with its evidence and one proposed change.
- **Save it** as good night does (`ob add "Day report <YYYY-MM-DD>" ... --tag day-report`), then close it at once (`ob close <ref> --note "day report, written by morning planning"`): there is no lock to wait for.

Done when every missing day has a closed `day-report` item.

## 3. Run good morning

Follow `skills/ob-good-morning` from its step 0. Its step 1.5 reads the reports just written, so their retro findings are asked one by one with every other item, routed the same way, and land in its closing table.

## Done when

- Every day of the last 7 has a `day-report` item.
- Good morning's own done-when holds, the retro findings of the new reports included.
