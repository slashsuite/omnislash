---
name: ob-going-to-bed
description: Overnight autonomous mode. Invoke when the user is going to sleep and wants the agent to work the ENTIRE buildable ticket queue to completion unattended, deciding and logging every key call for good morning. Progress over perfection; anything wrong gets fixed in the morning. Triggers on "going to bed", "overnight", "work through the night / the queue while I sleep", "run till it's done".
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

The user is going to sleep. **Work the entire buildable ticket queue to completion, unattended:** make reasonable calls on anything that would normally need them, **log every key decision** for good morning, and **handle all completions from this run before each admission sweep in step 4**. **Progress over perfection: anything wrong gets fixed in the morning.** You build on top of the `/ob-architect` role (charts, delegates, gates, lands); this skill sets the OVERNIGHT operating posture.

## The mandate
- **Stop only when step 4 finds no eligible work.** Never stop after one ticket. Never ask "what next?"
- **Never block on the user.** Do NOT use AskUserQuestion / EnterPlanMode / any "confirm?": the user is asleep. For every judgment call (routine execution of the logged serial plan is already covered), pick the most reasonable option, **LOG it** with `ob overnight decide` (what, why, doubt, undo), and continue.
- **Keep the pipeline MOVING.** With or without scoped admission, gate and land each build when completion re-invokes you. Default to one builder per repo. The architect may admit a qualifying pair without asking. When the user asks for parallel work, actively look for same-repo pairs. Any additional builder in the same repo must clear `ob-architect`'s 98% no-conflict bar. In the JSON map from `ob config get scoped_admission_by_repo`, only a project ID mapped to `true` is enabled. Missing or `false` means off. When enabled, follow **Enabled projects (scoped admission)** in `ob-architect`.
- Log parallel admissions and first refusals with `ob overnight decide`, including the reason and holder. For a conflict with this run's builder, include the planned retry, keep the ticket queued and recheck on completion. For enabled projects follow the retry procedure in **Enabled projects (scoped admission)** in `ob-architect`. Continue eligible work under the parallel rules above.
- Defer outside conflicts without waiting. Recheck them on each completion or watchdog wake and in step 4.2. Return a ticket to the frontier only when admission clears it. For invalid scope, correct and recheck the brief within the repeat limit if possible. Skip unresolved scope errors.
- **Retry transient failures once**, then move on and log it (a stalled or API-errored subagent is not a reason to stop the night).

## The floor that does NOT move: "progress over perfection" is not shipping broken
- **Still GATE every merge** exactly as the repo requires: typecheck clean · tests green (twice for DB) · smoke checks · migrations additive. "Progress over perfection" licenses imperfect **decisions and polish** (logged for morning); it does **NOT** license merging red or broken code. **A build that won't gate green is LOGGED as blocked and left uncommitted, never forced onto `main`.**
- **Standing safety lines are PERMANENT, never crossed, even in asleep mode:**
  - **Nothing sends to an external service** (WhatsApp / Slack / email / PR comment / posting a standup): drafts ONLY, always. No sends, ever, without a waking human.
  - **No destructive or irreversible action on real data**, especially financial. A data migration that needs a backup and a source freeze is a **needs-you** item: LOG it, do NOT run it.
  - **Migrations additive and non-destructive only**; back up first; never a destructive migration on the live DB.
  - **Secrets** stay in their token files (never committed); **DBs never in git**.
  - **Device or physical work** you can't do (no phone in hand) → LOG as needs-you.
- **Interactive / "feel" tickets** (prompt wording, UX, voice, visual polish): build the **functional/mechanical** version, gate it, land it if green, and **LOG "needs your feel-review in the morning."** NEVER self-declare the FEEL done: you cannot judge taste while the user sleeps; that stays the user's call.

## What to work, in priority order
1. **Buildable-now, fully-specifiable** (follow **Keep the pipeline MOVING** above): the bulk of the night.
2. **Blocked chains**: as each dependency lands, dispatch the newly-unblocked node.
3. **Interactive/feel** → build the functional core, land if green, flag for review.
4. **Needs-you / unsafe** (device · financial-data migration · anything requiring an external send or a human decision that materially risks real state) → **SKIP and LOG**, never force.

## The morning deliverable (this is the point)
- **The overnight log lives in ob, not in a file.** Every machine reads it, and only these commands write it, so its format cannot drift. Never write a review file into the repo.
  1. **Start the night:** `ob overnight start --project <your project>` before the first dispatch. It creates the night's run doc (or prints the existing one) and prints the date to pass as `--night`; the night is the date the run started, local time. Architects in other repos log on their own project the same way.
  2. **Log each key call as you make it.** Use `ob overnight decide '<decision>' --what '<what you did>' --why '<reason>' --doubt '<uncertainty or none>' --undo '<how to reverse it or none>' --project <p> --night <date>`. Single-quote every free-text value, here, in `ob note` and in `ob overnight summary`, and write an apostrophe inside it as `'\''`. Pass `--doubt` and `--undo` every time. Add `--context '<user request>'` when a call answers something the user said. Keep the printed identifier as the decision ref. Never edit a logged decision. For the same blocker, use `ob note <ref> '<ticket>: <change and reason>'` only when the result changes, including a skip or reinstatement. Give each new blocker its own decision, including a failed gate, exhausted retry, stalled build, missing prerequisite or dependency cycle.
  3. **Write the morning summary** as the run ends, one bullet per call: `ob overnight summary <section> --add '<line>' --project <p> --date <date>`.
     - **shipped**: each ticket and its gate result (test counts).
     - **review**: uncertain decisions, most consequential first, with their refs and how to reverse them. Put feel reviews of shipped work only here: `<ticket>: <what shipped> · check <what> at <location> (ref: <decision ref>)`. Feel-review summary bullets omit the undo. The decision itself keeps `--undo`.
     - **skipped**: only what is still unresolved when the run ends: skips, failed gates, exhausted retries and needs-you or unsafe work (device, data migration, external send, genuine forks). Give exactly what you need from the user to proceed: `<ticket>: <reason> (affected dependents: <ticket ids or none>) (user action: <action or none>) (ref: <decision ref>)`.
     - **next**: the ordered list for when the user wakes up. For each blocked ticket read its links with `ob show <ref> --json` (or the repo tracker's equivalent), follow only its unmet prerequisites (incoming `blocks` links and any the ticket body names) through the chain, and list its unmet dependencies and all distinct root blocker refs. Stop each chain when a ticket repeats and treat the cycle as one root blocker.
  4. **End with the night itself:** `ob overnight show --project <p> --date <date>` is your final message, as it prints.
- Mirror major calls onto the tracker where the work is (`ob log`, and issue comments) as before.
- **File every "needs you" item as a ticket (for `ob-good-morning`).** Each item in **Review these** and **Skipped / needs you** that needs the user's decision is also an `ob add` on your project with `--tag needs-owner`, its body the item block: `Architect: <slug>, thread <your threadId from t3_thread_configure>`, `Question:`, `Options:` (and what happens on each), `Recommended:`, `Source:` (the decision's ref). File it when you log it, not at the end. In the morning the user runs `ob-good-morning` in one thread: it gathers these from every architect, asks one by one and queues each answer into your thread, so act on an answer that arrives that way like one typed to you. An architect in another repo files it on its own project the same way; the ticket is ob's, never the repo's.
- **Morning lists.** When the user is back and the **Review these** and **Skipped / needs you** lists hold more than two items, walk them with `skills/ob-ask-one-by-one`; across several architects, `skills/ob-good-morning` does it in one thread. The overnight run itself still never blocks.
- End: set your `ob` agent note to "overnight run complete, see ob overnight show --project <p> --date <date>".

## Loop shape (the engine)
1. Read the frontier (`ob next` / the repo tracker / GitHub-issues frontier). Classify every item: buildable-now · interactive/feel · needs-you/unsafe.
2. Run `ob overnight start --project <project>` first. Use its date as `--night` and log the plan with `ob overnight decide`. Apply **Keep the pipeline MOVING** before every dispatch, including the first per repo. Dispatch and register each admitted build.
3. On each completion notification: **gate hard → land (the repo's flow: gate the builder's PR, merge it) → log key decisions → dispatch newly-unblocked or next-frontier work.**
4. Before stopping:
   1. On every completion or watchdog wake, reconcile this run's builders and handle completions in step 3. A builder that waits on the user, stays blocked or partial after you resolve everything the architect can decide, or is out of retries counts as handled once it is logged and filed for the morning. Leave its row and claims alone. Repeat until no other builder is running and no completion is unhandled.
   2. Refresh the frontier from step 1. Recheck admission once for each deferred outside conflict without waiting.
   3. If any work is eligible, dispatch it. Once a builder has launched, return to step 3 and repeat the sweep on the next stop attempt. If a dispatch launches nothing, handle that ticket, then try the next eligible one. If a holder causes the refusal, defer the ticket. If ob says the ticket is already live, log that and leave it to its builder. For any other refusal, correct the cause if the architect may do so and retry within the retry limits, or log the ticket as skipped with the reason. Go to 4.4 only when no eligible ticket is left to try or retry.
   4. Otherwise mark every ticket still held by an admission conflict skipped, whether the holder is outside or a builder from this run. Keep its planned recheck open if it has one, and list the ticket under **next**. Record missing prerequisites and cycles, then go to step 5.
5. Write the morning summary; update the `ob` note. Then stop; do not invent busywork.

## Adapt to the repo (inherits `/ob-architect` Step 0)
Each repo brings its own tracker, gate, migration safety net and landing flow. Use that repo's landing and gate discipline; this skill only changes the *posture* (unattended, decide-and-log, run-to-empty), never the safety floor.
