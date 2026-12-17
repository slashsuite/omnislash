---
name: ob-going-to-bed
description: Overnight autonomous mode. Invoke when the user is going to sleep and wants the agent to work the ENTIRE buildable ticket queue to completion unattended, deciding and logging every key call for good morning. Progress over perfection; anything wrong gets fixed in the morning. Triggers on "going to bed", "overnight", "work through the night / the queue while I sleep", "run till it's done".
---

The user is going to sleep. **Work the entire buildable ticket queue to completion, unattended:** make reasonable calls on anything that would normally need them, **log every key decision** for good morning, and **finish all buildable work, account for active work and exhaust required checks**. **Progress over perfection: anything wrong gets fixed in the morning.** You build on top of the `/ob-architect` role (charts, delegates, gates, lands); this skill sets the OVERNIGHT operating posture.

## The mandate
- **Finish all buildable work under *Loop shape*.** Dispatch → gate → land → pick the next → repeat. Stop only under *Loop shape*. Never ask "what next?": **there is no one to answer.**
- **Never block on the user.** Do NOT use AskUserQuestion / EnterPlanMode / any "confirm?": the user is asleep. For every judgment call (routine execution of the logged serial plan is already covered), pick the most reasonable option, **LOG it** with `ob overnight decide` (what, why, doubt, undo), and continue.
- **Keep the pipeline MOVING.** Follow **Picking the next ticket, in one place** in `ob-architect`. Use **Enabled projects (scoped admission)** in `ob-architect` only for a project ID mapped to `true`. Prefer parallel work when the admission and safety rules permit it.
- Log the plan before dispatch and each parallel admission or refusal with its reason. Register each build under `ob-architect`. Use one `ob overnight decide` entry per ticket and night for retries. Before each attempt append the blocker, action and allowance consumed with `ob note`. Append the outcome afterward.
- Continue eligible work, including compatible tickets in the same repo. For this run's holders recheck conflicts on handoff, land, failure or release. Never release another holder’s lease. If this run’s builder has ended and its lease still blocks work after reconciliation, log an operational skip with the release condition.
- Never wait for an outside holder. Recheck once on release or the first subsequent completion, whichever comes first. If still held, keep the final check pending. Only if still held at that final check, log the holder and resume condition and skip for the night.
- Per ticket per night allow two scope corrections across revisions for scoped projects only, one stall recovery and one shared transient retry across all operations including registration and landing. Read-only reconciliation costs no retry. Never reset allowances on a changed cause.
- **Unresolved work.** Reconcile incomplete attempts against rows, leases, PRs and checks. Retry only confirmed failures. On permanent failure or exhausted recovery preserve holds and log an `operational / unresolved` entry under `skipped` with last known state, holds and resume condition. Put the next check under `next`. Delegates also tell the architect. Never count unresolved work as shipped.

## The floor that does NOT move: "progress over perfection" is not shipping broken
- **Still GATE every merge** exactly as the repo requires: typecheck clean · tests green (twice for DB) · smoke checks · migrations additive. "Progress over perfection" licenses imperfect **decisions and polish** (logged for morning); it does **NOT** license merging red or broken code. **A build that won't gate green is LOGGED as blocked and left unmerged with branch and PR preserved, never forced onto `main`.**
- **Standing safety lines are PERMANENT, never crossed, even in asleep mode:**
  - Verify prior user authorization for each push, PR creation or merge against the named repo and branches. Overnight mode alone grants none. Defer unauthorized work, outbound messages, comments and other external writes until morning.
  - **No destructive or irreversible action on real data**, especially financial. A data migration that needs a backup and a source freeze is a **needs-you** item: LOG it, do NOT run it.
  - **Migrations additive and non-destructive only**; back up first; never a destructive migration on the live DB.
  - **Secrets** stay in their token files (never committed); **DBs never in git**.
  - **Device or physical work** you can't do (no phone in hand) → LOG as needs-you.
- **Interactive / "feel" tickets** (prompt wording, UX, voice, visual polish): build the **functional/mechanical** version, gate it, land it if green, and **LOG "needs your feel-review in the morning."** NEVER self-declare the FEEL done: you cannot judge taste while the user sleeps; that stays the user's call.

## What to work, in priority order
1. **Buildable-now, fully-specifiable** (follow **Keep the pipeline MOVING** above): the bulk of the night.
2. **Blocked chains**: as each dependency lands, dispatch the newly-unblocked node.
3. **Interactive/feel** → build the functional core, land if green, flag for review.
4. **Needs-you / unsafe** (device · financial-data migration · external actions outside the landing exception or a human decision that materially risks real state) → **SKIP and LOG**, never force.

## The morning deliverable (this is the point)
- **The overnight log lives in ob, not in a file.** Every machine reads it, and only these commands write it, so its format cannot drift. Never write a review file into the repo.
  1. **Recover the night first.** Read `ob overnight show --project <p>`. On resume reuse the original start date even after midnight. If uncertain stop dispatch and record the gap for morning. Only for a new night run `ob overnight start --project <your project>` before the first dispatch. It creates the night's run doc (or prints the existing one) and prints the date to pass as `--night`; the night is the date the run started, local time. Architects in other repos log on their own project the same way.
  2. **Log every key call as you make it** (don't batch at the end: if the session dies, the log survives): `ob overnight decide "<the decision, one line>" --what '<what you did>' --why '<why>' --doubt '<how sure, what could be wrong>' --undo '<how to change it in the morning>' --project <p> --night <date>`. Pass `--doubt` and `--undo` every time; leave one out only when there is truly nothing to say, and it shows as `not recorded`. Add `--context '<the user's words>'` when a call answers something the user said. A later change to a call is an `ob note <ref> '...'` on that decision, never a new edit of what you logged.
  3. **Write the morning summary** as the run ends, one bullet per call: `ob overnight summary shipped|review|skipped|next --add '<line>' --project <p> --date <date>`.
     - **shipped**: each ticket and its gate result (test counts).
     - **review**: every autonomous decision you're not fully sure about, most consequential first, each with how to reverse it (name the decision's ref).
     - **skipped**: mark any human action, access, approval or judgment `needs you` and specify the action. Mark other skips `operational`. Give the blocker, holder or scope error, attempts and condition to resume. Put feel review under **review**.
     - **next**: the ordered list for when the user wakes up.
  4. **End with the night itself:** `ob overnight show --project <p> --date <date>` is your final message, as it prints.
- Mirror major calls in the internal tracker with `ob log`.
- **File every "needs you" item as a ticket (for `ob-good-morning`).** Each needs-you item and each review requiring human input is also an `ob add` on your project with `--tag needs-owner`, its body the item block: `Architect: <slug>, thread <your threadId from t3_thread_configure>`, `Question:`, `Options:` (and what happens on each), `Recommended:`, `Source:` (the decision's ref). For actions state the required user step and proof in `Question:`. Keep `Options:` (act or defer, with consequences) and `Recommended:`. Reuse an existing request for the same project, underlying ticket and required action. Append new decision references to it. File it when you log it, not at the end. In the morning the user runs `ob-good-morning` in one thread: it gathers these from every architect, asks one by one and queues each answer into your thread, so act on an answer that arrives that way like one typed to you. An architect in another repo files it on its own project the same way; the ticket is ob's, never the repo's.
- **Morning lists.** Exclude operational skips. When the user is back and the **Review these** and **Skipped / needs you** lists hold more than two items, walk them with `skills/ob-ask-one-by-one`; across several architects, `skills/ob-good-morning` does it in one thread. The overnight run itself still never blocks.
- End: set your `ob` agent note to "overnight run complete, see ob overnight show --project <p> --date <date>".

## Loop shape (the engine)
1. Start or resume the night under **The morning deliverable**. Before any dispatch read `ob overnight show --project <p> --date <date>` and the decisions and notes for this night. Restore consumed allowances and reconcile unfinished attempts. Restore skips and pending checks too. If the attempt history is incomplete, hold the ticket for morning.
2. Verify the hourly `ob schedule` watchdog under **Work the queue to the end** in `ob-architect`. Try restoration once. If it fails, skip each new launch until monitoring returns. Reconcile active work now. Keep processing completion events and report any work that cannot be monitored under **Unresolved work**.
3. Read `ob next` or the repo frontier. Exclude owner requests, landed work and nightly skips. Log needs-you and unsafe work. For blocked or deferred tickets name the missing prerequisite or event. Dispatch eligible work under **Keep the pipeline MOVING**. Gate and land completed builds. Recompute eligibility after each land. Defer taste decisions to morning. They never keep the loop running.
4. Wait for active builds, gates, landings and pending completion events while no other work is ready. Exclude only work recorded under **Unresolved work**. Once these drain, perform each pending outside-holder final check once. Refresh the frontier. Resume for any eligible work without reopening finalized skips. Finish only after a fresh pass finds no active work, pending events, eligible tickets or retries.
5. Write the summary and update the agent note. Return the final `ob overnight show` output verbatim.

## Adapt to the repo (inherits `/ob-architect` Step 0)
`ob-architect` governs admission and landing. This skill governs overnight scheduling, retry budgets and termination. All repo safety requirements apply.
