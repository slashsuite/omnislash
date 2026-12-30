---
name: ob-good-morning
description: "Morning catch-up across every architect. Gathers what each architect shipped and everything it left for the lead overnight (or while they were away), shows a digest, then walks every open item one question at a time and sends each answer back to the architect that asked, so the lead never has to visit architect threads one by one. It is step 3 of ob-morning-planning, which the lead runs on good morning. Use it alone when they say I'm back, morning review, catch me up, what needs me, or run /ob-good-morning. Runs in any thread; it routes answers and never does the architects' work itself."
---

Follow [team and communication rules](../ob-cli/team.md).

# ob-good-morning

After a night away, every report and everything that needs the lead should be answerable in one thread: all the questions from all the architects that left something overnight, resolved one by one, instead of going to each architect to work out what it needs.

Good morning is step 3 of `ob-morning-planning`, the lead's one planning thread for the day, which then builds the day plan across every team. When the lead says good morning, run morning planning. Run good morning alone only when the lead asks for a catch-up and nothing else.

Before step 0 and at every lookup, filter out tickets tagged `inbox` using list metadata. Skip uncertain entries. Never open, summarize, tag, file or relay private inbox content here. Only morning planning step 3b handles it.

This thread is a switchboard. It reads, asks and routes. It does not land, dispatch, deploy, send anything external or change code: each answer goes back to the architect that owns the item, and that architect acts on it. Run it in a fresh thread from anywhere (in an architect thread only when today's focus is already set, so step 0 is skipped); it needs only `ob` and the T3 tools.

## 0. Set today's focus

**Run alone, when today's focus is already set** (an open `day-focus:<user>` item titled `Focus for <today's YYYY-MM-DD>: ...`), skip step 0 and start at step 1: the focus belongs to today's planning thread (`skills/ob-morning-planning`).

"Today's focus" is the work of the day. Across every team only the focus is done, unless a critical, an urgent or a flake comes in. It is not planned out long before: good morning names it and tags the obvious tickets, and more are added during the day as they are needed (`skills/ob-architect`, Picking the next ticket, item 6). It replaces the older `day-theme`, which only broke ties.

**Each user has their own focus.** Every focus tag carries the user it belongs to: `focus:<user>` on a ticket, `day-focus:<user>` on the day's focus item, `next-focus:<user>` on tomorrow's. `<user>` is the user's ob handle, lowercase; `ob` has no command that prints it yet, so read it from the tags already in use (`ob tags`, the `day-focus:` ones). Good morning sets the focus of the user who runs it and touches no other user's tags. The user lives in the tag until OmniSlash gives focus a responsible person.

1. **Ask before anything else**, through the question tool: "What is today's focus?" Offer yesterday's focus (`ob list --open --tag day-focus:<user>`) as "Keep yesterday's: <focus>", fill up to at least two options from the top of `ob list --open --by priority`, and let the lead type their own through Other. If they named tomorrow's focus the evening before (on a ticket, a handoff line or in a thread, recorded as below), offer that one first, marked (Recommended).
2. **Yesterday's unfinished focus tickets.** First run step 1b on each open ticket that carries the `focus:<user>` tag. A shipped one is not offered: untag it and list it for its architect to close (inside morning planning, keep the list for its step 4; alone, with `ob send`). For each remaining ticket in `ob list --open --tag focus:<user>`, ask Keep, Drop or Later in a separate question tool call, even if yesterday's focus continues. Later leaves it unchanged. Immediately record each Drop on today's focus item before removing the tag. Until step 4 creates it, use a dated note on the previous focus item or, if none exists, the decision in this planning thread. Transfer those decisions in step 4. On resume reconcile the dated decisions before offering or tagging any candidate. Never edit a drilled ticket to store a focus decision. The latest explicit decision for this user and day wins. Each dropped ticket loses the tag (`ob untag <ref> focus:<user>`).
3. **Tag the obvious.** Apply [focus eligibility](../ob-cli/team.md#focus-eligibility) and step 1b to each candidate first. Never tag a shipped ticket. Exclude every explicit Drop from automatic tagging and further focus offers for the rest of this planning pass, even on resume or a clear match. Only a new explicit instruction from the lead reverses a Drop. `ob tag <ref> focus:<user>` on every ticket the lead named and every open ticket across `ob project list` that clearly fits the focus (`ob search <words>`, `ob list --open --by priority`). Keep it light: no per-team walk, no ticket that only might fit. The rest is added during the day.
4. **Record it where every machine reads it.** Close yesterday's focus item (`ob close <ref> --note "superseded by <date>'s focus"`; also close any open `day-theme` item), then `ob add "Focus for <YYYY-MM-DD>: <focus>" --project <your main project> --tag day-focus:<user> --body "Lead, <YYYY-MM-DD>: <their words>. Tickets tagged this morning: <refs>. Dropped this pass: <refs or none>."`.
5. **Tell every architect at once.** For each team in `ob t3 team list`, `ob send <team> architect --body-file <file>`, which stores it in the architect's inbox and queues it into the open run, or starts a run whose brief lists it: `Today's focus (<date>, <ref>): <focus>. Your tickets in it: <refs, or none>. Work only tickets in a user's focus (this one: ob list --open --tag focus:<user>), plus any critical, urgent or flake. To add one, ask the lead with the question tool and tag it focus:<user> on their yes.` A send that exits 1 (T3 unreachable, or the run is open on another machine) leaves the message stored and unread; name that team in the closing report. Inside morning planning, skip this send: morning planning sends the focus with the day plan in its step 5.

**Tomorrow's focus, given the evening before.** When the lead names tomorrow's focus in any thread, that thread records it: `ob add "Focus for <tomorrow>: <focus>" --project <your main project> --tag next-focus:<user> --body "Lead, <date>: <their words>."`. Good morning reads `ob list --open --tag next-focus:<user>`, offers it in step 1, and closes it once the day's focus is recorded.

Then gather.

## 1. Gather

Collect every item that waits on the lead, from all five sources. Read only. Load the T3 tools with ToolSearch first (`t3_thread_list`, `t3_thread_read`, `t3_thread_send`).

1. **Tickets tagged `needs-owner`, every project.** Run `ob list --open --tag needs-owner --by priority` from any directory (no `--project` reads them all), then `ob show <ref>` for each. This is the main source: `ob-going-to-bed` files every "needs you" item this way, with the question, the options, the architect's recommendation and the architect's thread id in the body.
2. **Every live architect thread.** `t3_thread_list` with `allProjects: true` and `titleContains: "· architect"`; skip cancelled or settled ones. `t3_thread_read` each with `limit: 60` and `maxCharsPerItem: 8000` (the default cuts every message at 500 characters, mid-question), and read its messages since yesterday evening: the morning summary (`ob-going-to-bed` ends with one) and any question or "needs you" line that has no `needs-owner` ticket yet. An architect that wrote its question only in its thread still counts; you file the ticket for it in step 2.
3. **Overnight runs.** `ob overnight list --since <yesterday>` lists every architect's runs (a run that started before midnight carries yesterday's date); `ob overnight show --project <p> --date <d>` prints each one's morning summary and its decisions. Read "Review these" and "Skipped / needs you", and every decision's `doubt:` line: a doubt that names the lead ("the lead may want...") is an item, its question the doubt and its options the decision as made and its `undo:`.
4. **Builds waiting on the lead's yes.** `ob agents` rows reading `needs-human`, and `ob spinoff gateable` entries whose state is `needs-human` (those wait for the lead's `/ob-spinoff-handoff`).
5. **The latest day reports.** `ob-good-night` saves each night's report (what shipped, the day's token usage, a retro of the day) as an ob item tagged `day-report`: `ob list --tag day-report --by created --limit 5` (a higher limit after more than 5 nights away), then `ob show <ref>` for each. Each retro finding in them with no answer noted on its report is an item: the question is "adopt this change?", with the finding's evidence and proposed change. On a yes, the change goes to the architect that owns the rules (a rule or skill change it makes itself, or a ticket). Note the answer on the day report (`ob note <ref> "<finding>: adopted as <ref> | skipped: <why>"`).

Then de-duplicate: the same question can show up in a ticket, a thread and a log. One item per decision, with every source noted.

## 1b. Read each ticket's children and states

A ticket is **shipped** when it is `done`, when its build is `landed` in `ob spinoff list`, or when a ticket that supersedes it is shipped. Read this for every ticket an item names, before the item is asked or filed, so no option that already shipped is offered:

1. `ob show <ref>` for its status, and its rows in `ob spinoff list`.
2. For each `<- spun_off_from` and `<- supersedes` link on it, `ob show <id>` and its `ob spinoff list` rows, and follow their links in turn, down to the last child.

Match each option's proposed work against the ticket, every child found and every ticket that supersedes one of them, not only the refs the option names. An option is shipped when the ticket that holds its work is shipped. A parent is not shipped because one of its children is.

Exclude spike reviews from this shipped-work check. In good morning, drop every shipped option from its item and name it as shipped in the digest. A yes or no question whose yes asks for shipped work is not asked. An either or question with a shipped option is asked on the rest only when the rest still makes sense, and the question says what shipped. An item with nothing left to ask is not asked and not filed in step 2. If it already has a `needs-owner` ticket and no other question remains: `ob note <ref> "Already shipped as <refs>; not asked, <YYYY-MM-DD>"`, `ob untag <ref> needs-owner`, and tell its team's architect with `ob send` to close it or re-scope it. (A retro of 2026-12-10 found good morning asked the lead to build proposals that had already shipped as child tickets of the ticket it asked about.)

## 2. File what has no ticket

For each item found only in a thread, a log or a row, give the answer a home. When the item is about a ticket that already exists (a builder's PR question, a ticket an architect asks to add to the focus), tag that ticket `needs-owner` and `ob note` the item block on it. Otherwise file it:

```
ob add "<the question, as a decision>" --project <the architect's project> --priority <as urgent as it is> \
  --tag needs-owner --body "<the item block below>"
```

The item block, the same one `ob-going-to-bed` writes:

```
Architect: <architect slug>, thread <threadId>
Question: <one sentence>
Options: <each option, and what happens on it>
Recommended: <the architect's pick, and why>
Source: <log path and entry, or thread, or row>
```

An item that needs no decision (pure information: "this ticket stays open until the next failure prints") is not an item. It goes in the digest only.

## 3. Show the digest

One message before the first question of step 4:

- When the lead was away more than one night (a weekend), include each day report from the last good morning on, that day included (the date of the `day-focus` item closed in step 0): its date, ref, shipped count and usage total, so they can open any with `ob show <ref>`.
- For each architect include the refs shipped overnight and how many items wait on the lead.
- Anything already pushed to the lead's phone overnight, so they know it is covered here.
- The order you will ask in: anything urgent or blocking a builder first, then decisions that unblock queued work, then reviews and taste calls (a spike acceptance counts as a review), then housekeeping. Within a level, the oldest first.

No question goes in this message.

## 4. Ask, one at a time

Follow `ob-ask-one-by-one`: every item through the supported question channel, one per call, each answer recorded before the next question. Each question stands on its own: name the project, the ticket by name and ref, what the architect found, and the options with the architect's recommendation first and marked (Recommended). Add an option "Later" (leave it open) to every question.

A question the lead cannot answer from the dialog alone (a page to look at, a diff, a theme check) says where to look, with the LAN URL or the file path, and offers "I looked: yes", "I looked: no, because…" and "Later".

**A spike item** is an item tagged `spike`, `for-owner` and `needs-owner` (the spike's handoff added `needs-owner`). If `for-owner` is missing, check `ob show <ref>` for a legacy lead question or reviewed handoff in Decisions. Route a pending or ambiguous review to the architect for tag repair before asking. Never process it as an ordinary item. Only a clearly unrelated question uses ordinary routing.

Read the handoff with `ob show <ref>` or `ob spinoff show <ref>`. Include the handoff timestamp and row from Decisions, dated parent findings and any report PR URL and head SHA in the question, decision note and relay. With no PR show the parent findings. Before recording or untagging, re-read `ob show <ref>`, check the parent notes and any PR head against what the lead saw. A later handoff can supersede the answer even on the same commit. If stale or unclear, leave tags alone and refer it to the architect for a fresh question. Offer accept, feedback, drop and Later. Mark one (Recommended) only when a note on the spike from the architect names it (`ob show <ref>`). Record feedback in the lead’s own words. A bare "feedback" pick gets one follow-up question for the words, and those words are what step 5 notes and sends.

## 5. Route each answer, at once

On “Later”, leave tags unchanged and skip the note, untag and action relay. Send only a deferral notice if the planning procedure requires one to suppress repeat questions. For spikes follow the silent deferral below. Move to the next question.

Before any note, untag or relay for a build approval, apply [the approval rules](../ob-ask-one-by-one/SKILL.md). Include the exact question and the lead's exact answer, ticket, coordination row, current head SHA and source thread in both note and relay. The recipient must verify the lead's answer in today's planning thread on the focus item and recheck the row and head. If this is a standalone catch-up or evidence is missing or stale, keep the hold and route a request for fresh direct confirmation through the handoff procedure. Never relay that answer as authorization.

Reserve `needs-owner` and `for-owner` on spike rows for the current spike review. Before applying a spike transition, move any unrelated outstanding questions to linked ordinary `needs-owner` items using step 2. Preserve deferrals, provenance and the original question. Reuse existing linked items and verify each link and open question before changing the spike tags. On failure leave the spike unchanged and report the blocker.

Before removing `needs-owner` from an ordinary ticket, check for other unanswered or deferred questions on the same ticket. If any remain or the status is unclear, retain `needs-owner` and relay only the resolved decision. This includes shipped items. For spikes use the transition below.

For each verified answer, before the next question:

1. Record the exact question, verbatim answer, date, source thread and any required build or spike evidence together with `ob note`. Use the same decision identity and evidence in the relay.
2. Only after the last open question is resolved, run `ob untag <ref> needs-owner`. For a spike, see the spike answers below.
3. Tell the owning team's architect with `ob send <team> architect --body-file <file>`, one message: `The lead answered <ref> (<title>). Question: <exact question>. Answer: <answer>. Source: <thread, date and applicable evidence>. Act only on this decision.` For a spike, `<answer>` starts with `accepted:`, `dropped:` or `feedback:` (`Answer: feedback: <their words>.`). ob stores it in the architect's inbox and queues it into the open run, or starts a run whose brief lists it, so a run that ended since the item was written does not matter. The item block's `Architect:` slug (`architect-<team>`) names the team; never send to its thread id. If the send exits 1 (T3 unreachable, or the run is open on another machine), the message stays stored and unread and the note on the ticket stands; say so in the closing report.
4. If the answer is yes to adding a ticket to today's focus, tag it here (`ob tag <ref> focus:<user>`) before you send the answer, so the day plan holds it.
5. If the answer is "yes, land it" for a `needs-human` build, the Architect routes the verified decision for [handoff](../ob-spinoff-handoff/SKILL.md) with `--owner-yes`. The Sentinel gates and merges ordinary builds. Do not run it here.

**Spike answers** (a spike item, as step 4 defines it). If it has no `Architect:` item block, the team is the one in `ob t3 team list` whose members include the spike's project. Apply step 2 as follows only for explicit decisions on the current answer. Later changes nothing. Step 3 sends the decision once.
- Accept or drop: `ob untag <ref> needs-owner for-owner`. The architect gates and merges any accepted report or closes a dropped PR unmerged. The spike stays open until the lead says to close it by name.
- Feedback: `ob untag <ref> needs-owner` only; `for-owner` stays. Do not send it to the builder thread: step 3 sends it to the team's architect, which routes it to the same builder for rework. The spike's next handoff adds `needs-owner` again.
- Later: keep both tags, no note, nothing sent.

An answer that asks for an external send or a destructive step is routed like any other: the architect still shows the lead the exact content (or the backup) and asks again before it acts. This skill's answer is never that confirmation.

A new rule the lead gives while answering ("from now on…") goes in a skill or `CLAUDE.md` the same turn: route it to the architect that owns the rules to chart.

## 6. Close

Report the project, ticket, question, answer or "Later", and recipient for each item. Include what remains open ("Later" items, anything an architect could not be reached for, spikes sent back with feedback, which keep `for-owner`, and every accepted or dropped spike still open, from `ob list --open --tag spike` and the decision in each one's `ob show <ref>`). Inside morning planning, finish good morning and return to step 3b.

## Done when

- Today's focus was asked first, is on an open `day-focus:<user>` item, yesterday's unfinished focus tickets were kept, untagged or deferred with tags intact, the eligible obvious tickets excluding Drops carry the `focus:<user>` tag, and every team's architect has it in its inbox (or the closing report says why not; inside morning planning, its step 5 sends it). Run alone on a day whose focus was already set, step 0 was skipped.
- Every open `needs-owner` ticket and every architect question found in step 1 has the lead's answer or a "Later", or was closed out in step 1b as already shipped.
- No question offered an option that had already shipped.
- Every answered item has its note, has its `needs-owner` tag cleared only after the last open question or the applicable spike transition, and its team's architect has the answer in its inbox (or the closing report says why not). A spike with feedback keeps `for-owner` until the lead accepts or drops it.
- The closing report is the last message (inside morning planning, the last message of good morning).

## A refresher on an earlier day

When the lead asks what happened on a day, or about something specific from one, find that day's report (`ob list --tag day-report --by created`, titled `Day report <YYYY-MM-DD>`) and answer from it with `ob show <ref>`, then from the refs it names. Read threads only when the report does not hold the answer.
