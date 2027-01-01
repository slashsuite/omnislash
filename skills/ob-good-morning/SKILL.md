---
name: ob-good-morning
description: "Catch up across teams in the daily planner. Gather overnight outcomes and unresolved decisions. Group scope in morning planning and route separate approvals individually. Use for catch me up, morning review, what needs me or /ob-good-morning."
---

Follow [team and communication rules](../ob-cli/team.md).

# ob-good-morning

After a night away, every report and everything that needs the lead should be answerable in one thread: all the questions from all the architects that left something overnight, resolved one by one, instead of going to each architect to work out what it needs.

Good morning is step 3 of `ob-morning-planning`, the lead's one planning thread for the day, which then builds the day plan across every team. When the lead says good morning, run morning planning. Run good morning alone only when the lead asks for a catch-up and nothing else.

Before step 0 and at every lookup, filter out tickets tagged `inbox` using list metadata. Skip uncertain entries. Never open, summarize, tag, file or relay private inbox content here. Only morning planning step 3b handles it.

This thread reads, asks and routes. It never lands, dispatches, deploys, sends externally or changes code.

## 0. Use the daily planner

On standalone entry or resume first follow [morning planning step 0](../ob-morning-planning/SKILL.md) in catch-up mode, even with existing focus or from a role. Only the owner continues after daily report delivery. Inside planning use the following lookup rules directly without restarting it.

- Identify the lead's lowercase handle from `ob tags` and existing `day-focus:<user>` records. Never guess between users. Read today's item, previous open and closed focus items, dated decisions predating today's item and verified earlier decisions in this planner. Reconcile offers and answers by user, day and ticket on today's item before any proposal. Preserve the planning line. Latest explicit decision wins, including prior Keeps, Drops, refusals and deferrals. Outstanding offers remain pending. Only explicit reversal changes a settled decision.
- For planning inventory read `ob list --open --tag next-focus:<user>` for the date, prior focus, every `focus:<user>` carryover, named work, matches across projects via `ob search <words>`, `ob list --open --by priority` and all `morning:<date>` tags for today and the preceding seven days. Prefer the lead's advance direction. Treat matches as candidates only. A focus theme alone never authorizes tagging.
- Apply [focus eligibility](../ob-cli/team.md#focus-eligibility) and step 1b. Show already focused work as context, never as new additions. Undecided carryover can be kept or moved out in the draft. Show exclusions, held work and shipped close lines separately. Preserve prior decisions and outstanding offers even on a clear match. Handle shipped tag cleanup only as an explicitly confirmed change after rechecking status and holds.
- Route all scope decisions, including requests found during catch-up, to morning planning step 4 before asking. In standalone mode gather first, then run that path only for requested changes, returning here after step 5 there. Never file or ask a second focus question in steps 2–5 below.
- After verified confirmation only, update the same item with `ob edit <ref> --title "Focus for <YYYY-MM-DD>: <confirmed focus>"` and note the decision and verified ticket results. Close superseded older focus and legacy day-theme items and the consumed next-focus item once, preserving history. Morning planning step 5 alone sends the plan.

When the lead explicitly names tomorrow's focus, record or update one dated `next-focus:<user>` item in the main project with their direction. Leave today's scope unchanged.

## 1. Gather

Collect every item that waits on the lead, from all five sources. Read only. Use structured decision records and sanitized summaries only.

1. **Tickets tagged `needs-owner`, every project.** Run `ob list --open --tag needs-owner --by priority` from any directory (no `--project` reads them all), then `ob show <ref>` for each. This is the main source: `ob-going-to-bed` files every "needs you" item this way, with the question, the options, the architect's recommendation and the architect's thread id in the body.
2. **Every live architect thread.** Use `t3_thread_list` across projects and `ob role status <team>` for each team. Check structured pending requests, recorded relays and outstanding decision items. Include unfiled requests with their origin. Mark unavailable coverage, never search message history.
3. **Overnight runs.** `ob overnight list --since <yesterday>` lists every architect's runs (a run that started before midnight carries yesterday's date); `ob overnight show --project <p> --date <d>` prints each one's morning summary and its decisions. Read "Review these" and "Skipped / needs you", and every decision's `doubt:` line: a doubt that names the lead ("the lead may want...") is an item, its question the doubt and its options the decision as made and its `undo:`.
4. **Builds waiting on the lead's yes.** `ob agents` rows reading `needs-human`, and `ob spinoff gateable` entries whose state is `needs-human` (those wait for the lead's `/ob-spinoff-handoff`).
5. **Day reports by covered date.** Use the complete title-date index from morning planning steps 1–2, including all reconstructed references. Refresh it with the same exhaustive all-status lookup on resume or standalone entry and before supplementing it with outstanding findings. Select by title date for the last seven complete SAST days and any longer absence since the previous catch-up. Include unresolved findings carried forward. Read each safe report with `ob show <ref>`, deduplicate by report and finding, and reconcile recorded answers and dated deferrals. Never truncate by creation order. Each remaining unanswered retro finding is an item: the question is "adopt this change?", with the finding's evidence and proposed change. On a yes, the change goes to the architect that owns the rules (a rule or skill change it makes itself, or a ticket). After the step 5 operation record, note the answer on the day report (`ob note <ref> "<finding>: adopted as <ref> | skipped: <why>"`).

Then separate scope from approvals and de-duplicate: the same question can show up in a ticket, a thread and a log. One item per decision, with every source noted.

## 1b. Read each ticket's children and states

A ticket is **shipped** when it is `done`, when its build is `landed` in `ob spinoff list`, or when a ticket that supersedes it is shipped. Read this for every ticket an item names, before the item is asked or filed, so no option that already shipped is offered:

1. `ob show <ref>` for its status, and its rows in `ob spinoff list`.
2. For each `<- spun_off_from` and `<- supersedes` link on it, `ob show <id>` and its `ob spinoff list` rows, and follow their links in turn, down to the last child.

Match each option's proposed work against the ticket, every child found and every ticket that supersedes one of them, not only the refs the option names. An option is shipped when the ticket that holds its work is shipped. A parent is not shipped because one of its children is.

Exclude spike reviews and standalone build approvals. Route scope cleanup through morning planning step 4 only. During read-only gather collect ordinary cleanup for step 2. Remove shipped options from the proposed question and name what shipped in the summary. Ask only about meaningful remaining choices. Never ask or file an empty question.

For an existing ordinary question wholly resolved by shipment, use step 5’s operation record **before any cleanup write**. In place of a lead answer record the original question identity, dated shipment evidence (matching work, refs, status or landed row and any child or replacement chain), destination and three separate pending operations. Recheck the evidence and current questions before each operation.

1. Record `ob note <ref> "<question identity> already shipped as <refs>, <YYYY-MM-DD>"` for that question.
2. Run `ob untag <ref> needs-owner` only after the last open question is resolved. Preserve the tag for any other open, deferred or uncertain decision.
3. Notify the originating team's architect once via `ob send` with the question identity and evidence, requesting closure or rescoping as appropriate. Never present this as a lead answer or clear a hold.

On resume reconcile the note, tag disposition and notification independently through step 5 even after the tag disappears. If shipment no longer holds or the request changed, suspend the remaining cleanup and flag the conflict for reconciliation. Never use partial shipment to resolve a still-open question.

## 2. File what has no ticket

Before step 1b cleanup or filing, apply [question routing](../ob-ask-one-by-one/SKILL.md) to all question writes, including shipped cleanup. Use linked ordinary items for drilled tickets and unrelated spike questions. Keep scope in the planner. Execute the recorded ordinary cleanup before filing. For each remaining decision reuse an existing question or record the item block on its ordinary ticket with `needs-owner`. Otherwise file it:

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

## 3. Show the catch-up summary

Before separate questions show only new catch-up information. Link missed day reports since the previous focus, summarize overnight deliveries and waiting counts per team, flag already notified items and name gaps. Do not repeat the usage report or scope question. Order remaining decisions by urgent blockers, queued work, reviews and housekeeping, oldest first within each level.

## 4. Ask, one at a time

**Every mode outside full planning excludes build approvals**, including standalone usage review and catch-up, even when the thread owns planning. Before filing, cleanup, asking or relaying, identify these requests and preserve all holds and tags. Check pending requests, existing referrals and unfinished full-planning answers first. Keep a pending approval with its original route. Record unfinished full-planning approvals on the focus item by origin, row and head for reconciliation when full planning resumes. For a new request refer the requester once to [direct handoff](../ob-spinoff-handoff/SKILL.md) for a separate exact lead approval. Record its intent by origin, row and head on today’s focus item before sending and verify delivery afterward. On interruption reconcile the referral with stored delivery before routing again. Never turn a catch-up answer into authorization or duplicate a pending approval.

Recover unfinished operations below before filtering by tags, recorded answers, deferrals or pending requests. Apply morning planning step 6’s existing-request rule to every gathered ordinary question, including unfiled and duplicate sources. Before issuing or resuming, check the original and current threads and any recorded relay destinations with `t3_pending_request` (list, then read matching request ids with the correct environment). Match the decision, item and applicable revision, not just a shared ticket. Reconcile answers and deferrals first.

- **Pending elsewhere:** preserve the original request, tags and route. Record the decision identity, environment, thread and request id on the focus item. Direct the lead to that question in its original thread and record the referral before counting it as routed. Do not issue another question, answer on the lead’s behalf or relay a decision. Recheck the saved route on resume even if the item no longer appears in gather.
- **Pending here:** continue the existing request in place. **Unissued here:** ask only after confirming there is no answer, deferral or outstanding request. Record preparation and issuance as in morning planning step 4. A missing request after interruption, inaccessible origin or uncertain match requires reconciliation with the original route before reissuing. An empty list alone cannot prove a prior request was never sent.

Follow `ob-ask-one-by-one`: each remaining non-scope item through the supported question channel, one per call, each answer recorded before the next question. Each question stands on its own: name the project, the ticket by name and ref, what the architect found, and the options with the architect's recommendation first and marked (Recommended). Add an option "Later" (leave it open) to every question.

A question the lead cannot answer from the dialog alone (a page to look at, a diff, a theme check) says where to look, with the LAN URL or the file path, and offers "I looked: yes", "I looked: no, because…" and "Later".

**A spike item** is an item tagged `spike`, `for-owner` and `needs-owner` (the spike's handoff added `needs-owner`). If `for-owner` is missing, check `ob show <ref>` for a legacy lead question or reviewed handoff in Decisions. Route a pending or ambiguous review to the architect for tag repair before asking. Never process it as an ordinary item. Only a clearly unrelated question uses ordinary routing.

Read the handoff with `ob show <ref>` or `ob spinoff show <ref>`. Include the handoff timestamp and row from Decisions, dated parent findings and any report PR URL and head SHA in the question, decision note and relay. With no PR show the parent findings. Before recording or untagging, re-read `ob show <ref>`, check the parent notes and any PR head against what the lead saw. A later handoff can supersede the answer even on the same commit. If stale or unclear, leave tags alone and refer it to the architect for a fresh question. Offer accept, feedback, drop and Later. Mark one (Recommended) only when a note on the spike from the architect names it (`ob show <ref>`). Record feedback in the lead’s own words. A bare "feedback" pick gets one follow-up question for the words, and those words are what step 5 notes and sends.

## 5. Route each answer, at once

### Recover unfinished answers

Use this procedure for ordinary shipped cleanup in step 1b, catch-up answers and morning planning step 6 relays, including spike feedback and build decisions. For shipped cleanup substitute the verifying thread and shipment evidence for the answering thread and answer throughout, including after interruption. No lead response is expected. Scope uses morning planning step 4. Private mail stays in its private records. Ordinary catch-up Later uses only the dated deferral below and spike Later remains silent.

1. Before modifying any question, tags or links or sending an answer, write and verify an operation record with `ob note` on the focus item. Key it by user, date, original request, question item, originating thread and applicable row, head and handoff revision. Include answering thread and environment, mode, exact question and verified answer or durable evidence references, destination and pending operations for each note, link, tag transition and relay. Keep unrelated questions on linked ordinary items for spikes and drilled tickets. Use the actual spike for its own review. If interrupted before recording, recover the exact request and either the verified answer or fresh shipment evidence first. Unverified words never authorize action.
2. On every entry after the daily report, scan focus records including prior days and duplicate records for unfinished operations even when the original tag is gone. Reconcile before skipping answered questions or completed stages. Check current ownership, mode, superseding answers and the original decision evidence before each operation. Verify results and record completion individually. Compare current notes, links and tags with intended outcomes and repair missing receipts. Never repeat successful writes, undo newer decisions or clear another unanswered question. Resume only confirmed missing operations without re-asking.
3. For spike review answers recheck step 4’s handoff identity, parent findings, row, timestamp and PR head even after a partial tag transition. Existing feedback keeps `for-owner`. Complete a missing feedback relay only to the originating team’s architect. For build approvals require full planning at answer and recovery, the original verified planning thread, exact approval and unchanged row and head under the approval rules below. After takeover preserve the original answering pair and reference. A successor cannot reissue another thread’s answer as its own. A prior planning line or stored delivery alone cannot authorize action. If the original thread no longer matches the current planning pair, preserve the hold and use the separate direct handoff route after checking for pending requests. Never resend an already stored answer. On stale, superseded or unverifiable evidence suspend remaining writes and authorization, preserve holds and refer for fresh verification. A recorded answer alone is insufficient.
4. Check stored delivery by decision identity and destination before retrying. Use the stored message id or verified send receipt for `ob send`, including stored-but-unread messages. For `t3_thread_send` check the original send result and destination receipt. A timeout, missing local receipt or exit code alone proves neither absence nor success. If uncertain leave delivery open, report it and reconcile with the recipient before retrying. Never mine inbox or conversation bodies. Finish only when every applicable operation is verified or explicitly superseded.

### Apply the verified decision

For ordinary catch-up “Later”, before moving on record the deferral on today's focus item with SAST date, user, source question and item, originating and answering threads, and applicable row and revision. Keep all tags and holds unchanged. Send no action relay. Suppress that identity through the day unless the lead explicitly reopens it. On the next SAST day recheck status, existing answers and pending requests before offering again. On interruption recover the exact answer from its request record and repair the dated note before asking anything again. Unknown delivery or answer stays pending. For spike reviews use only the silent deferral below.

Only in full planning, before any note, untag or relay for a build approval, apply [the approval rules](../ob-ask-one-by-one/SKILL.md). Include the exact question and the lead's exact answer, ticket, coordination row, current head SHA and source thread in both note and relay. The recipient must verify the lead's answer in today's planning thread on the focus item and recheck the row and head. If evidence is missing or stale, keep the hold and route a request for fresh direct confirmation through the handoff procedure. Never relay that answer as authorization.

Reserve `needs-owner` and `for-owner` on spike rows for the current spike review. Before applying a spike transition, move any unrelated outstanding questions to linked ordinary `needs-owner` items using step 2. Preserve deferrals, provenance and the original question. Reuse existing linked items and verify each link and open question before changing the spike tags. On failure leave the spike unchanged and report the blocker.

Before removing `needs-owner` from an ordinary ticket, check for other unanswered or deferred questions on the same ticket. If any remain or the status is unclear, retain `needs-owner` and relay only the resolved decision. This includes shipped items. For spikes use the transition below.

For each verified answer, follow the operation record above before the next question. Apply these steps in order:

1. Record the exact question, verbatim answer, date, source thread and any required build or spike evidence together with `ob note`. Use the same decision identity and evidence in the relay.
2. Only after the last open question is resolved, run `ob untag <ref> needs-owner`. For a spike, see the spike answers below.
3. Tell the owning team's architect with `ob send <team> architect --body-file <file>`, one message: `The lead answered <ref> (<title>). Question: <exact question>. Answer: <answer>. Source: <thread, date and applicable evidence>. Act only on this decision.` For a spike, `<answer>` starts with `accepted:`, `dropped:` or `feedback:` (`Answer: feedback: <their words>.`). ob stores it in the architect's inbox and queues it into the open run, or starts a run whose brief lists it, so a run that ended since the item was written does not matter. The item block's `Architect:` slug (`architect-<team>`) names the team; never send to its thread id. If delivery fails after verified storage, report the unread message without resending.
4. Only in full planning with separate exact approval, if the answer is "yes, land it" for a `needs-human` build, the Architect routes the verified decision for [handoff](../ob-spinoff-handoff/SKILL.md) with `--owner-yes`. The Sentinel gates and merges ordinary builds. Do not run it here.

**Spike answers** (a spike item, as step 4 defines it). If it has no `Architect:` item block, the team is the one in `ob t3 team list` whose members include the spike's project. Apply step 2 as follows only for explicit decisions on the current answer. Later changes nothing. Step 3 sends the decision once.
- Accept or drop: `ob untag <ref> needs-owner for-owner`. The architect gates and merges any accepted report or closes a dropped PR unmerged. The spike stays open until the lead says to close it by name.
- Feedback: `ob untag <ref> needs-owner` only; `for-owner` stays. Do not send it to the builder thread: step 3 sends it to the team's architect, which routes it to the same builder for rework. The spike's next handoff adds `needs-owner` again.
- Later: keep both tags, no note, nothing sent.

An answer that asks for an external send or a destructive step is routed like any other: the architect still shows the lead the exact content (or the backup) and asks again before it acts. This skill's answer is never that confirmation.

A new rule the lead gives while answering ("from now on…") goes in a skill or `CLAUDE.md` the same turn: route it to the architect that owns the rules to chart.

## 6. Close

Report the project, ticket, question, disposition and recipient for each item. Distinguish verified shipment, answered, deferred and pending elsewhere. Show the original route for the latter. Include what remains open ("Later" items, anything an architect could not be reached for, spikes sent back with feedback, which keep `for-owner`, and every accepted or dropped spike still open, from `ob list --open --tag spike` and the decision in each one's `ob show <ref>`). Inside morning planning, finish good morning and return to step 3b.

## Done when

- The daily planner owns report delivery. Every scope source is reconciled there, including pending offers and exceptions. Outside full planning, build approvals remain held. Verified direct referrals, existing pending approvals elsewhere and recorded queues for full planning satisfy only this session’s routing duty. Standalone catch-up sets no focus on its own.
- Exclude those separately routed build approvals from the answer requirement. For each remaining ordinary question, a verified outstanding request elsewhere with the lead directed to it satisfies this catch-up’s routing duty only. It stays open and unanswered. Pending here, awaiting issuance here and uncertain routes do not count as complete. All other applicable decisions require the lead’s answer, explicit Later or verified shipment cleanup.
- No question offered an option that had already shipped.
- Every unfinished operation is accounted for on the focus record. Every answered item has its note, has its `needs-owner` tag cleared only after the last open question or the applicable spike transition, and its team's architect has the answer in its inbox (or the closing report says why not). A spike with feedback keeps `for-owner` until the lead accepts or drops it.
- The closing report is the last message (inside morning planning, the last message of good morning).

## A refresher on an earlier day

When the lead asks what happened on a day, or about something specific from one, find that day's report (`ob list --tag day-report --by created`, titled `Day report <YYYY-MM-DD>`) and answer from it with `ob show <ref>`, then from the refs it names. Use only safe structured evidence to fill gaps. State what remains unknown.
