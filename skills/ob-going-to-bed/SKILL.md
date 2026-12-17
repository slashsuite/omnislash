---
name: ob-going-to-bed
description: Overnight autonomous mode. Invoke when the user is going to sleep and wants the agent to finish eligible work unattended and account for every remaining ticket, deciding and logging every key call for good morning. Progress over perfection; anything wrong gets fixed in the morning. Triggers on "going to bed", "overnight", "work through the night / the queue while I sleep", "run till it's done".
---

Finish eligible work while the user sleeps. Log decisions, blockers and resume conditions for morning. Follow `ob-architect` with the overnight limits below.

## The mandate
- **Never block on the user.** Do NOT use AskUserQuestion / EnterPlanMode / any "confirm?": the user is asleep. For every judgment call (routine execution of the logged serial plan is already covered), pick the most reasonable option, **LOG it** with `ob overnight decide` (what, why, doubt, undo), and continue.
- **Keep the pipeline MOVING.** Follow **Picking the next ticket, in one place** in `ob-architect`. Use **Enabled projects (scoped admission)** in `ob-architect` only for a project ID mapped to `true`. Default to one builder per repo. Seek parallel work on request under the same 98% threshold.
- Log the initial plan, admissions and refusals with `ob overnight decide`. Register each build. Before a scope correction record its number and reason with `ob note` on the decision. Append the outcome afterward.
- Continue eligible work, including compatible tickets in the same repo. For this run's holders recheck conflicts on handoff, land, failure or release. Never release another holder’s lease. Keep rechecking through gating and landing. If no remaining event can free the lease, log the block under **Unresolved work**.
- Never wait for an outside holder. Schedule a final check immediately on discovery. Recheck once on release or the first subsequent completion, whichever comes first. Cancel the final check if cleared. If still held at the final check, log the holder and resume condition and skip for the night.
- Only scoped projects get scope corrections, at most twice per ticket per night across revisions. On exhaustion or any other failed, stalled or uncertain operation use **Unresolved work**.
- **Unresolved work.** Preserve work and holds. Never replay an uncertain action. Record a nightly skip with evidence and the next verification step under **The morning deliverable**. Exclude skipped work from all active and eligible counts, including pending events for that work.

## The floor that does NOT move: "progress over perfection" is not shipping broken
- **Still GATE every merge** exactly as the repo requires: typecheck clean · tests green (twice for DB) · smoke checks · migrations additive. "Progress over perfection" licenses imperfect **decisions and polish** (logged for morning); it does **NOT** license merging red or broken code. **A build that won't gate green is LOGGED as blocked and left unmerged with branch and PR preserved, never forced onto `main`.**
- **Standing safety lines are PERMANENT, never crossed, even in asleep mode:**
  - **Landing exception.** Allow required internal `ob` operations. The only external writes allowed are pushes, PR creation and merges with prior user authorization for the repo and branches. Check before dispatch and each write. If authorization is missing preserve the work and skip the affected action as `needs you`.
  - **No destructive or irreversible action on real data**, especially financial. A data migration that needs a backup and a source freeze is a **needs-you** item: LOG it, do NOT run it.
  - **Migrations additive and non-destructive only**; back up first; never a destructive migration on the live DB.
  - **Secrets** stay in their token files (never committed); **DBs never in git**.
  - **Device or physical work** you can't do (no phone in hand) → LOG as needs-you.
- For feel tickets build the functional core. Land only if green and authorized. Leave taste judgments for morning review.

## What to work, in priority order
1. **Buildable-now, fully-specifiable** (follow **Keep the pipeline MOVING** above): the bulk of the night.
2. **Blocked chains**: as each dependency lands, dispatch the newly-unblocked node.
3. **Needs-you / unsafe** (device · financial-data migration · external actions outside the landing exception or a human decision that materially risks real state) → **SKIP and LOG**, never force.

## The morning deliverable (this is the point)
- **The overnight log lives in ob, not in a file.** Every machine reads it, and only these commands write it, so its format cannot drift. Never write a review file into the repo.
  1. Start a new night with `ob overnight start --project <p>`. Save its date in the agent note. On resume use only that recorded active night, even after midnight. If uncertain, preserve all work, stop and report the gap in the agent note for morning.
  2. **Log every key call as you make it** (don't batch at the end: if the session dies, the log survives): `ob overnight decide "<the decision, one line>" --what '<what you did>' --why '<why>' --doubt '<how sure, what could be wrong>' --undo '<how to change it in the morning>' --project <p> --night <date>`. Pass `--doubt` and `--undo` every time; leave one out only when there is truly nothing to say, and it shows as `not recorded`. Add `--context '<the user's words>'` when a call answers something the user said. A later change to a call is an `ob note <ref> '...'` on that decision, never a new edit of what you logged.
  3. **Write the morning summary** as the run ends, one bullet per call: `ob overnight summary shipped|review|skipped|next --add '<line>' --project <p> --date <date>`.
     - **shipped**: confirmed lands only, with merge SHA and gate results.
     - **review**: every autonomous decision you're not fully sure about, most consequential first, each with how to reverse it (name the decision's ref).
     - **skipped**: mark any human action, access, approval or judgment `needs you` and specify the action. Mark other skips `operational`. Give the blocker, holder or scope error, attempts and condition to resume. Put feel review under **review**.
     - **next**: the ordered list for when the user wakes up.
  4. **End with the night itself:** `ob overnight show --project <p> --date <date>` is your final message, as it prints.
- Mirror major calls in the internal tracker with `ob log`.
- **File every "needs you" item as a ticket (for `ob-good-morning`).** Each needs-you item and each review requiring human input is also an `ob add` on your project with `--tag needs-owner`, its body the item block: `Architect: <slug>, thread <your threadId from t3_thread_configure>`, `Question:`, `Options:` (and what happens on each), `Recommended:`, `Source:` (the decision's ref). For actions state the required user step and proof in `Question:`. Keep `Options:` (act or defer, with consequences) and `Recommended:`. Reuse only an open, unanswered request for the same project, underlying ticket and required action. Refresh its receiving architect and thread and append new decision references. File it when you log it, not at the end. In the morning the user runs `ob-good-morning` in one thread: it gathers these from every architect, asks one by one and queues each answer into your thread, so act on an answer that arrives that way like one typed to you. An architect in another repo files it on its own project the same way; the ticket is ob's, never the repo's.
- **Morning lists.** Exclude operational skips. When the user is back and the **Review these** and **Skipped / needs you** lists hold more than two items, walk them with `skills/ob-ask-one-by-one`; across several architects, `skills/ob-good-morning` does it in one thread. The overnight run itself still never blocks.
- End: set your `ob` agent note to "overnight run complete, see ob overnight show --project <p> --date <date>".

## Loop shape (the engine)
1. Start or resume the night under **The morning deliverable**. Before any dispatch read `ob overnight show --project <p> --date <date>` and the decisions and notes for this night. Count prior corrections. Treat incomplete history as **Unresolved work** until the attempt record can be verified.
2. Check the hourly watchdog under **Work the queue to the end** in `ob-architect`. If unavailable, stop new dispatches for the night and record affected tickets and unmonitored work under **Unresolved work**. Require restored monitoring to resume.
3. Read `ob next` or the repo frontier. Exclude owner requests, landed work and nightly skips. Log needs-you and unsafe work. For blocked or deferred tickets name the missing prerequisite or event. Dispatch eligible work under **Keep the pipeline MOVING**. Gate completed builds. Land only if green and authorized. Recompute eligibility after each land. Defer taste decisions to morning. They never keep the loop running.
4. Wait for active builds, gates, landings and pending completion events while no other work is ready. Once these drain, perform each pending outside-holder final check once. Refresh the frontier. Resume for any eligible work without reopening finalized skips. Finish only after a fresh pass finds no active work, pending events, mandatory checks, eligible tickets or retries.
5. Write the summary and update the agent note. Return the final `ob overnight show` output verbatim.

## Adapt to the repo (inherits `/ob-architect` Step 0)
`ob-architect` governs admission and landing. This skill governs overnight scheduling, retry budgets and termination. All repo safety requirements apply.
