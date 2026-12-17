---
name: ob-going-to-bed
description: Overnight autonomous mode. Invoke when the user is going to sleep and wants the agent to work the ENTIRE buildable ticket queue to completion unattended, deciding and logging every key call for good morning. Progress over perfection; anything wrong gets fixed in the morning. Triggers on "going to bed", "overnight", "work through the night / the queue while I sleep", "run till it's done".
---

The user is going to sleep. **Work the entire buildable ticket queue to completion, unattended:** make reasonable calls on anything that would normally need them, **log every key decision** for good morning, and **finish all buildable work, resolve active work and exhaust required checks**. **Progress over perfection: anything wrong gets fixed in the morning.** You build on top of the `/ob-architect` role (charts, delegates, gates, lands); this skill sets the OVERNIGHT operating posture.

## The mandate
- **Finish all buildable work under *Loop shape*.** Dispatch → gate → land → pick the next → repeat. Stop only under *Loop shape*. Never ask "what next?": **there is no one to answer.**
- **Never block on the user.** Do NOT use AskUserQuestion / EnterPlanMode / any "confirm?": the user is asleep. For every judgment call (routine execution of the logged serial plan is already covered), pick the most reasonable option, **LOG it** with `ob overnight decide` (what, why, doubt, undo), and continue.
- **Keep the pipeline MOVING.** With or without scoped admission, follow **Model trial** in `ob-architect`. Hold both PRs until a winner or sole continuation is confirmed. Gate and land eligible builds on completion. Default to one builder per repo. The architect may admit a qualifying pair without asking. When the user asks for parallel work, actively look for same-repo pairs. Any additional builder in the same repo must clear `ob-architect`'s 98% no-conflict bar. In the JSON map from `ob config get scoped_admission_by_repo`, only a project ID mapped to `true` is enabled. Missing or `false` means off. When enabled, follow **Enabled projects (scoped admission)** in `ob-architect`.
- Use `ob-architect` for admission mechanics. The timing and budgets below govern overnight retries. Log parallel admissions and one decision per refused or failed ticket per project and night with `ob overnight decide`. Record the cause and resume condition. Before retrying append `ob note <decision> 'attempt <outside|final|scope|dispatch|build|stall|gate> <number> <holder or cause>'`. Recover counts from these notes. Record changes and outcomes there. Never release another holder's lease.
- When admission refuses a ticket for a conflict, defer it temporarily. Continue with other eligible work. In the same repo, apply the one-builder default, the 98% bar and the applicable admission rules above.
- For holders in this run only, recheck conflicts on handoff, land, failure or release. Verify release after permitted cleanup. A retained claim still blocks. Check stalls hourly. Retry each transient dispatch, build or gate infrastructure failure once per category per ticket. Verify no duplicate launch first. Use the watchdog recovery once for a stall. For permanent failures, exhausted retries or required intervention, log the blocker and defer the ticket and its true dependents for the night. Recheck independent work when the claim clears.
- Never wait for an outside holder. Recheck once on release or the first subsequent completion, whichever comes first. At shutdown expire any unused event retry and check once more. On continued refusal log the holder and resume condition, skip the ticket for the night and defer its dependents. Neither allowance resets on a new refusal.
- After the initial invalid scope refusal allow two corrective resubmissions across all revisions that night or the remaining `ob-architect` allowance, whichever is smaller. Dispatch if clear. If no safe correction remains, log the error and skip for the night.

## The floor that does NOT move: "progress over perfection" is not shipping broken
- **Still GATE every merge** exactly as the repo requires: typecheck clean · tests green (twice for DB) · smoke checks · migrations additive. "Progress over perfection" licenses imperfect **decisions and polish** (logged for morning); it does **NOT** license merging red or broken code. **A build that won't gate green is LOGGED as blocked and left uncommitted, never forced onto `main`.**
- **Standing safety lines are PERMANENT, never crossed, even in asleep mode:**
  - Authorized pushes, PR creation and merges may proceed. Draft external messages, including issue and PR comments, for morning approval.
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
  2. **Log every key call as you make it** (don't batch at the end: if the session dies, the log survives): `ob overnight decide "<the decision, one line>" --what '<what you did>' --why '<why>' --doubt '<how sure, what could be wrong>' --undo '<how to change it in the morning>' --project <p> --night <date>`. Pass `--doubt` and `--undo` every time; leave one out only when there is truly nothing to say, and it shows as `not recorded`. Add `--context '<the user's words>'` when a call answers something the user said. A later change to a call is an `ob note <ref> '...'` on that decision, never a new edit of what you logged.
  3. **Write the morning summary** as the run ends, one bullet per call: `ob overnight summary shipped|review|skipped|next --add '<line>' --project <p> --date <date>`.
     - **shipped**: each ticket and its gate result (test counts).
     - **review**: every autonomous decision you're not fully sure about, most consequential first, each with how to reverse it (name the decision's ref).
     - **skipped**: mark any human action, access, approval or judgment `needs you` and specify the action. Mark other skips `operational`. Give the blocker, holder or scope error, attempts and condition to resume. Put feel review under **review**.
     - **next**: the ordered list for when the user wakes up.
  4. **End with the night itself:** `ob overnight show --project <p> --date <date>` is your final message, as it prints.
- Mirror major calls in the internal tracker with `ob log`.
- **File every "needs you" item as a ticket (for `ob-good-morning`).** Each needs-you item and each review requiring human input is also an `ob add` on your project with `--tag needs-owner`, its body the item block: `Architect: <slug>, thread <your threadId from t3_thread_configure>`, `Question:`, `Options:` (and what happens on each), `Recommended:`, `Source:` (the decision's ref). For action alone give the required action instead of options and a recommendation. File it when you log it, not at the end. In the morning the user runs `ob-good-morning` in one thread: it gathers these from every architect, asks one by one and queues each answer into your thread, so act on an answer that arrives that way like one typed to you. An architect in another repo files it on its own project the same way; the ticket is ob's, never the repo's.
- **Morning lists.** Exclude operational skips. When the user is back and the **Review these** and **Skipped / needs you** lists hold more than two items, walk them with `skills/ob-ask-one-by-one`; across several architects, `skills/ob-good-morning` does it in one thread. The overnight run itself still never blocks.
- End: set your `ob` agent note to "overnight run complete, see ob overnight show --project <p> --date <date>".

## Loop shape (the engine)
1. Read the frontier (`ob next` / the repo tracker / GitHub-issues frontier). Classify every item: buildable-now · interactive/feel · needs-you/unsafe.
2. Run `ob overnight start --project <project>` first. Verify the hourly watchdog under **Work the queue to the end** in `ob-architect`. Restore missing or disabled monitoring there. If verification fails, monitor active work directly and defer new launches until restored. Log persistent failure as a blocker. Use the run date as `--night` and log the plan with `ob overnight decide`. Apply **Keep the pipeline MOVING** before every dispatch, including the first per repo. Dispatch and register each admitted build.
3. On completion apply the trial rules, gate and land eligible builds. Verify release, log the outcome, recheck affected conflicts and dispatch newly eligible work.
4. Exclude shipped work, completed functional work awaiting feel review, needs-you or unsafe items, nightly skips and chains blocked by excluded work. Count only retries due now or awaiting this run's active work. When otherwise idle perform the final outside checks. Resume for eligible tickets. Finish only when no eligible work, active builds, pending gates, pending retries or unused final checks remain.
5. Write the summary and update the agent note. Run `ob overnight show --project <p> --date <date>`. Return its output verbatim and stop.

## Adapt to the repo (inherits `/ob-architect` Step 0)
Each repo brings its own tracker, gate, migration safety net and landing flow. Use that repo's landing and gate discipline; this skill only changes the *posture* (unattended, decide-and-log, run-to-empty), never the safety floor.
