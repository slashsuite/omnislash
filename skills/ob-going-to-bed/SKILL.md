---
name: ob-going-to-bed
description: Overnight autonomous mode. Invoke when the user is going to sleep and wants the agent to work the ENTIRE buildable ticket queue to completion unattended, deciding and logging every key call for good morning. Progress over perfection; anything wrong gets fixed in the morning. Triggers on "going to bed", "overnight", "work through the night / the queue while I sleep", "run till it's done".
---

The user is going to sleep. **Work the entire buildable ticket queue to completion, unattended:** make reasonable calls on anything that would normally need them, **log every key decision** for good morning, and **keep going until the buildable frontier is empty and no builder from this run is still running**. **Progress over perfection: anything wrong gets fixed in the morning.** You build on top of the `/ob-architect` role (charts, delegates, gates, lands); this skill sets the OVERNIGHT operating posture.

## The mandate
- **Keep going until the buildable frontier is EMPTY and no builder from this run is still running.** Dispatch → gate → land → pick the next → repeat. Never stop after one ticket. Never ask "what next?": **there is no one to answer.**
- **Never block on the user.** Do NOT use AskUserQuestion / EnterPlanMode / any "confirm?": the user is asleep. For every judgment call (routine execution of the logged serial plan is already covered), pick the most reasonable option, **LOG it** with `ob overnight decide` (what, why, doubt, undo), and continue.
- **Keep the pipeline MOVING.** With or without scoped admission, gate and land each build when completion re-invokes you. Default to one builder per repo. The architect may admit a qualifying pair without asking. When the user asks for parallel work, actively look for same-repo pairs. Any additional builder in the same repo must clear `ob-architect`'s 98% no-conflict bar. In the JSON map from `ob config get scoped_admission_by_repo`, only a project ID mapped to `true` is enabled. Missing or `false` means off. When enabled, follow **Enabled projects (scoped admission)** in `ob-architect`.
- Log each parallel admission and the first refusal per ticket with the reason. Include the holder and planned retry for a conflict. Follow **Enabled projects (scoped admission)** in `ob-architect` for enabled projects. Continue eligible work, including same-repo tickets admitted under the parallel rules above. Recheck admission on completion or release in the blocked repo.
- For invalid scope, correct and recheck the brief within the repeat limit if possible. Mark unresolved outside conflicts and scope errors as skips without waiting. Return a ticket to the frontier only when admission confirms the conflict has cleared.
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
  2. **Log each key call as you make it.** Use `ob overnight decide '<decision>' --what '<what you did>' --why '<reason>' --doubt '<uncertainty or none>' --undo '<how to reverse it or none>' --project '<project>' --night '<date>'`. For a skip without a logged refusal use `ob overnight decide 'skipped: <ticket>: <reason>' --what '<work deferred>' --why '<reason>' --doubt '<uncertainty or none>' --undo '<retry condition>' --project '<project>' --night '<date>'`. Keep the returned ref or, if absent, the decision ID. A first refusal and its skip share one decision. If the refusal is already logged, use its ref for the skip. Append any later skip, rechecks and reinstatement with `ob note '<first refusal or skip ref>' '<ticket>: <result and reason>'`. An unchanged recheck creates no new decision. When answering the user, add `--context '<user request>'` to the decision. Record other changes with `ob note '<original decision ref>' '<change>'`.
  3. **Write the morning summary** as the run ends. Use one call per bullet, replacing `<section>` with a name below: `ob overnight summary '<section>' --add '<line>' --project '<project>' --date '<date>'`.
     - **shipped**: each ticket and its gate result (test counts).
     - **review**: list uncertain decisions in order of consequence with the decision ref and how to reverse each one. For each outstanding feel review, even after shipping, use a separate bullet: `<ticket ref>: <what shipped> · check <what to check> · try at <location>`. Omit decision and undo fields for feel reviews.
     - **skipped**: list unresolved skips, unresolved gate failures and exhausted retries. Include device checks, data migration, feel review, external sends and genuine forks that block work. State exactly what you need from the user to proceed. Use `ob overnight summary skipped --add '<ticket>: <reason> (affected dependents: <refs or none>) (user action: <action or none>)' --project '<project>' --date '<date>'`.
     - **next**: order the remaining work. List each ticket blocked by an unmet dependency with the blocking skip's decision ref.
  4. **End with the night itself:** `ob overnight show --project <p> --date <date>` is your final message, as it prints.
- Mirror major calls onto the tracker where the work is (`ob log`, and issue comments) as before.
- **File every "needs you" item as a ticket (for `ob-good-morning`).** Each item in **Review these** and **Skipped / needs you** that needs the user's decision is also an `ob add` on your project with `--tag needs-owner`, its body the item block: `Architect: <slug>, thread <your threadId from t3_thread_configure>`, `Question:`, `Options:` (and what happens on each), `Recommended:`, `Source:` (the decision's ref). File it when you log it, not at the end. In the morning the user runs `ob-good-morning` in one thread: it gathers these from every architect, asks one by one and queues each answer into your thread, so act on an answer that arrives that way like one typed to you. An architect in another repo files it on its own project the same way; the ticket is ob's, never the repo's.
- **Morning lists.** When the user is back and the **Review these** and **Skipped / needs you** lists hold more than two items, walk them with `skills/ob-ask-one-by-one`; across several architects, `skills/ob-good-morning` does it in one thread. The overnight run itself still never blocks.
- End: set your `ob` agent note to "overnight run complete, see ob overnight show --project <p> --date <date>".

## Loop shape (the engine)
1. Read the frontier (`ob next` / the repo tracker / GitHub-issues frontier). Classify every item: buildable-now · interactive/feel · needs-you/unsafe.
2. Run `ob overnight start --project <project>` first. Use its date as `--night` and log the plan with `ob overnight decide`. Apply **Keep the pipeline MOVING** before every dispatch, including the first per repo. Dispatch and register each admitted build.
3. On each completion notification: **gate hard → land (the repo's flow: gate the builder's PR, merge it) → log key decisions → dispatch newly-unblocked or next-frontier work.**
4. When no work is eligible and a builder from this run is still running, wait for completion or the watchdog. Never wait just for an outside holder. When no work is eligible and no builder from this run remains, recheck admission once for every unresolved outside conflict without waiting, even without an observed release. Finish the sweep. If work becomes eligible, resume the loop and sweep again on the next stop attempt. Otherwise only needs-you or unsafe tickets, unresolved skips, tickets blocked by failed gates or exhausted retries, and tickets with an unmet dependency on one of those items may remain.
5. Write the morning summary; update the `ob` note. Then stop; do not invent busywork.

## Adapt to the repo (inherits `/ob-architect` Step 0)
Each repo brings its own tracker, gate, migration safety net and landing flow. Use that repo's landing and gate discipline; this skill only changes the *posture* (unattended, decide-and-log, run-to-empty), never the safety floor.
