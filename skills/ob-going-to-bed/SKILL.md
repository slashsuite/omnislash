---
name: ob-going-to-bed
description: Overnight autonomous mode. Invoke when the user is going to sleep and wants the agent to finish eligible work unattended and account for every remaining ticket, deciding and logging every key call for good morning. Progress over perfection; anything wrong gets fixed in the morning. Triggers on "going to bed", "overnight", "work through the night / the queue while I sleep", "run till it's done".
---

Finish eligible work while the user sleeps. Log decisions, blockers and resume conditions for morning. Follow `ob-architect` with the overnight limits below.

## The mandate
- **Never block on the user.** Do NOT use AskUserQuestion / EnterPlanMode / any "confirm?": the user is asleep. For every judgment call (routine execution of the logged serial plan is already covered), pick the most reasonable option, **LOG it** with `ob overnight decide` (what, why, doubt, undo), and continue.
- **Keep the pipeline MOVING.** Follow **Picking the next ticket, in one place** in `ob-architect`. In the JSON map from `ob config get scoped_admission_by_repo`, only a project ID mapped to `true` is enabled. Missing or `false` means off. When enabled, follow **Enabled projects (scoped admission)** in `ob-architect`. Follow the one-builder default and 98% no-conflict rule for additional builders in the same repo.
- Log each admission and each refusal with `ob overnight decide`, including the reason. For a conflict with a builder from this run, include the holder and planned retry in that entry. Log the plan. Register each build. Count each scope correction when recorded against the ticket’s overnight decision, before execution.
- Continue eligible work, including compatible tickets in the same repo. Recheck this run’s conflicts on completion and inspect `ob lease status` on queue passes. Never release another holder’s lease.
- Never wait for an outside holder. Recheck once at the next completion if one occurs. Cancel the final check if cleared. Only the final check at queue drain can turn a continuing outside block into a nightly skip. Log the holder and resume condition.
- For scoped projects correct scope at most twice per ticket per night across revisions. Follow ordinary gate remediation. Retry a confirmed transient failure once if safe. On exhaustion or unresolved uncertainty use **Unresolved work**. Never replay an uncertain action.
- **Unresolved work.** Log the blocker and next check under **skipped**. Preserve uncertain holds. A skip prevents dispatch only. Track running or uncertain work and its events until execution ends or another monitor confirms takeover. Record the successor and confirmation. Exclude confirmed transfers and their events from this run’s active work and pending checks.

## The floor that does NOT move: "progress over perfection" is not shipping broken
- **Still GATE every merge** exactly as the repo requires: typecheck clean · tests green (twice for DB) · smoke checks · migrations additive. "Progress over perfection" licenses imperfect **decisions and polish** (logged for morning); it does **NOT** license merging red or broken code. **A build that won't gate green is LOGGED as blocked and left unmerged with branch and PR preserved, never forced onto `main`.**
- **Standing safety lines are PERMANENT, never crossed, even in asleep mode:**
  - **Landing exception.** No external communications. For you and delegates the only external writes are pushes, PR creation and merges with recorded user authorization for that operation, repo and branch. Skip unauthorized actions as `needs you`. Continue safe independent local work. Only the assigned gating role may merge, after recorded gates pass on that exact head.
  - **No destructive or irreversible action on real data**, especially financial. A data migration that needs a backup and a source freeze is a **needs-you** item: LOG it, do NOT run it.
  - **Migrations additive and non-destructive only**; back up first; never a destructive migration on the live DB.
  - **Secrets** stay in their token files (never committed); **DBs never in git**.
  - **Device or physical work** you can't do (no phone in hand) → LOG as needs-you.
## What to work, in priority order
1. **Buildable-now, fully-specifiable** (follow **Keep the pipeline MOVING** above): the bulk of the night.
2. **Blocked chains**: as each dependency lands, dispatch the newly-unblocked node.
3. Interactive work: build the functional core and leave feel review for morning. NEVER self-declare the FEEL done: you cannot judge taste while the user sleeps; that stays the user's call.
4. **Needs-you / unsafe** (device · financial-data migration · external actions outside the landing exception or a human decision that materially risks real state) → **SKIP and LOG**, never force.

## The morning deliverable (this is the point)
- **The overnight log lives in ob, not in a file.** Every machine reads it, and only these commands write it, so its format cannot drift. Never write a review file into the repo.
  1. Start a new night with `ob overnight start --project <p>`. Save its date in the agent note. On resume use only that recorded active night, even after midnight. If uncertain, suspend dispatch and night-specific writes. Keep monitoring active work and report any monitoring gap in the agent note.
  2. **Log every key call as you make it** (don't batch at the end: if the session dies, the log survives): `ob overnight decide "<the decision, one line>" --what '<what you did>' --why '<why>' --doubt '<how sure, what could be wrong>' --undo '<how to change it in the morning>' --project <p> --night <date>`. Pass `--doubt` and `--undo` every time; leave one out only when there is truly nothing to say, and it shows as `not recorded`. Add `--context '<the user's words>'` when a call answers something the user said. A later change to a call is an `ob note <ref> '...'` on that decision, never a new edit of what you logged.
  3. **Write the morning summary** as the run ends, adding only missing entries for each ticket or decision: `ob overnight summary shipped|review|skipped|next --add '<line>' --project <p> --date <date>`.
     - **shipped**: confirmed lands only, with merge SHA, gate results and test counts for each run.
     - **review**: every autonomous decision you're not fully sure about, most consequential first, each with how to reverse it (name the decision's ref).
     - **skipped**: mark any human action, access, approval or judgment `needs you` and specify the action. Mark other skips `operational`. Give the blocker, holder or scope error, attempts and condition to resume. Put feel review under **review**.
     - **next**: the ordered list for when the user wakes up.
  4. **End with the night itself:** `ob overnight show --project <p> --date <date>` is your final message, as it prints.
- Mirror major calls in the internal tracker with `ob log`.
- **File every "needs you" item as a ticket (for `ob-good-morning`).** Each needs-you item and each review requiring human input is also an `ob add` on your project with `--tag needs-owner`, its body the item block: `Architect: <slug>, thread <your threadId from t3_thread_configure>`, `Question:`, `Options:` (and what happens on each), `Recommended:`, `Source:` (the decision's ref). For actions state the required user step and proof in `Question:`. Keep `Options:` (act or defer, with consequences) and `Recommended:`. Reuse an open request only when its source confirms the same ticket and action. Flag ambiguity in the morning note. File it when you log it, not at the end. In the morning the user runs `ob-good-morning` in one thread: it gathers these from every architect, asks one by one and queues each answer into your thread, so act on an answer that arrives that way like one typed to you.
- **Morning lists.** Exclude operational skips. When the user is back and the **Review these** and **Skipped / needs you** lists hold more than two items, walk them with `skills/ob-ask-one-by-one`; across several architects, `skills/ob-good-morning` does it in one thread. The overnight run itself still never blocks.
- End: set your `ob` agent note to "overnight run complete, see ob overnight show --project <p> --date <date>".

## Loop shape (the engine)
1. Start or resume the night under **The morning deliverable**. Before any dispatch read `ob overnight show --project <p> --date <date>` and the decisions and notes for this night. Count prior corrections. Log unverifiable attempts under **Unresolved work**.
2. Check the hourly watchdog under **Work the queue to the end** in `ob-architect`. If unavailable, log launches blocked by the watchdog as operational skips for the night. Require restored monitoring to resume. Keep monitoring existing work. If monitoring is impossible, report the gap and never mark the night complete.
3. Check the full project queue. Dispatch eligible work under **Keep the pipeline MOVING**. Gate completed builds and land only if green and authorized. Refresh after each land.
4. Wait for active builds, gates, landings and pending completion events while no other work is ready. Once these drain, perform each pending outside-holder final check once. Refresh the frontier. Resume for any eligible work without reopening finalized skips. Finish only after a fresh pass finds no active work, pending events, mandatory checks or eligible work.
5. Account for each remaining ticket and its blocker in the morning summary. Update the agent note and return the final `ob overnight show` output verbatim.
