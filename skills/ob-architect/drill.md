## Drill down before you dispatch

**Carry lead intent into the brief.** For a Muse handover [verify approval](../ob-design-review/SKILL.md#check-the-handover) first. For direct requests use the lead's current instructions. Resolve conflicting or changed decisions with the lead. Keep the private ticket and its Decisions as the delivery record. Link the approved source and review when present. Before Measure twice, put the redacted goal, exclusions and observable expectations directly in the ticket. Map each in-scope outcome to a numbered `## Done when` checkbox and a reproducible check, including relevant failure states. For screens name the approved states, viewport and visible differences to check. Name sibling tickets for deferred outcomes and separate rollout-only checks from builder criteria. Readers must be able to judge intent without opening private files.

**Choose PR boundaries by behaviour and ownership.** Keep one project-local change with its tests and docs when they verify and roll back together. Split unrelated behaviours that can be verified and reverted independently. Give shared root config, tooling, contracts, migrations, dependency updates and bulk formatting their own PRs.

- Keep an 800-line React date picker, its tests and usage docs together. Reverting the picker removes all three.
- Separate even a one-line root compiler setting from the picker. Check all affected projects. If the picker depends on the setting, land the setting first and dispatch the picker against updated main.
- Split date filtering from CSV export even on the same page. Each has its own checks and either can be reverted alone.

Architects that are not thorough enough in their planning spin off tickets before they understand the problem: drill down further first.

**Plan ahead, not at dispatch time.** Planning is the architect's job, and dispatch must never wait on it. Being lazy at planning shows when a ticket is due to start and the architect only then finds it has not drilled it; be eager in planning, fleshing out tickets.
- Capture stays fast: a new idea is ticketed at once. Drilling it starts in the architect's next free moment, not when its turn comes.
- While a builder runs, the architect works the queue ahead of it, meaning only the tickets today's focus allows (Picking the next ticket, item 6). Each of the next three tickets in its order gets `## Drilled`, `## Done when` and a `go` from `ob spinoff check`, so each is ready the moment the slot frees. With fewer than three queued, every queued ticket is ready.
- Drilling ahead is also where conflicts surface. Read each queued ticket against the others and against what landed today, so two tickets do not plan the same thing two ways.
- When a ticket's turn comes, dispatch is a re-read, not a first read. If main or the ticket's sources moved since the check, have a background subagent re-read the parts that moved, then check again.
- An idle architect with an undrilled ticket in its queue is falling short. So is a watchdog run that only waits on a builder. Unless **A run that ends** applies, start or advance the next eligible drill. Record the ticket, worker ID, evidence owed and continuation in the role record. Reuse active work and yield. On completion verify evidence and current eligibility, finish the drill and make the dispatch decision yourself.
- Reporting "not drilled yet" when the lead wants to start a ticket is the failure this rule exists to stop.

**A drill takes at most 3 minutes**, from the subagent's brief to the written `## Drilled`; the blind reviewer in Measure twice comes after it. Tell the subagent to return what it has within 2 minutes. Send a follow-up only when it returns early; gathering ends at the 2-minute mark, and the last minute is for reading what came back and writing.
- The drill reads code, `ob` state, logs, the live page and evidence that already exists. It does not build a trial of the change, run a test suite, wait for a browser lease or make a setup. The builder proves the change, against `## Done when`.
- A UI comparison reads the captures the project already has, made by its one shared capture command. Never build a setup for a drill. When captures are missing or old, finish the drill from the code and the live page, and make fresh captures a `## Done when` item. When the project has no capture command, file one ticket for it (look for an open one first), finish the drill, and dispatch a ticket that needs fresh captures only after the command is on main.
- Use the last minute to write `## Drilled`. Each fact not found goes under **What is still unknown**, with who resolves it and how. The builder resolves only a fact that cannot change the design or the safety of the change, by a named check in `## Done when`. Any other fact is settled before dispatch: when reading can find it, one more read of at most 3 minutes per ticket for all such facts together; a lead answer when the call is theirs; a spike when only an experiment can tell. What that read does not find goes to the lead or a spike, never to another read.

Before `ob spinoff`, have a read-only background subagent gather the evidence below. Make the design calls yourself and write `## Drilled` from its findings:

1. **The real problem.** Observe it where it can be observed: logs, `ob` state, the live page, the failing output. State the cause, or say the cause is not yet known. A symptom is not a problem statement.
2. **The code.** Read what the change touches: `file:line` for the change, its callers, the tests that cover it. Look for the same pattern elsewhere, and include those places or rule them out by name. **Every instance, not the first one:** a ticket that fixes a pattern or renames something carries the grep it ran, across every repo the name lives in, and the hit count; a ticket that copies a file names its source at a SHA and re-reads it at dispatch. Three of the audited misses were a second copy nobody grepped for.
3. **The assumptions.** Check each fact the ask, a note or another architect's message asserts against its source, including `ob issue landed`. A brief can be confidently wrong: one told an architect the pixelslash repo was private when it was public, and one `gh` call would have caught it. **Include what the build needs from its surroundings:** each secret a CI job reads (`gh secret list`), the code path the design relies on, read on `origin/main` (one design assumed a reader that reads nothing), and for prompt or rule text, that each new rule can be satisfied at the step where it is read.
4. **The design calls.** Make them here and record the choice and why. Leave a call to the builder only by naming it.
5. **The proof.** Say what will show it works, including anything tests cannot show and how it gets checked live. **Proof runs where the code runs:** name the process and machine that run the change in production (the client or the API server, the desktop or a server) and prove that path, not a fake seam standing in for it (one fix landed in the client while `ob close` runs on the server; another's fake seam hid its bug). A flake, race or new concurrency test is proven by a reproduction that fails on the old code and a loop on the CI runner class, never by a CI skip. **Name the one fact the change is safe because of**, for example "nothing else writes this column" or "every caller passes a resolved path", and how far its proof got: `said` (someone asserted it), `pointed` (a `file:line` shows it), `walked` (every caller or path read), `ran` (a command or test showed it), `live` (seen in production or the real app). A risky change whose fact stopped at `said` is not ready to dispatch.
6. **What is still unknown.** Name it. An unknown that changes the design gets answered first: a further read, a spike, or a question to the lead.

Scale it to the ticket: a one-line copy fix may take a few lines, a cross-cutting change takes real reading. Effort goes on the investigation, not the length of the section. A drill-down that shows the ticket is wrong, already done or several tickets changes the ticket before anything is dispatched. **`ob spinoff` enforces this:** a new dispatch of a ticket with no non-empty `## Drilled` section is refused, leaving no row, in the same refusal that names a missing `## Done when`. The gate checks only that the section exists and has content; the blind reviewer judges its quality. A spike and `--no-check '<why>'` are exempt. **Delegate every investigation** (Standing lines): brief it with the question and what is already ruled out. Its finding is evidence. Decide from the `file:line` and output it quotes, and send a gap back to it only before the 2-minute mark; after that the gap goes under **What is still unknown**.

## Every drilled ticket starts with `## Summary`

A person must understand the ticket without reading `## Drilled`. Put `## Summary` first in the body, above every other section. Keep the original ask; when it has no heading, put it under `## Ask` below the summary. Write the summary for someone who does not know the code.

- Say what is wrong or wanted, what will change for the person who uses it, and anything the lead still has to decide.
- When the plan changes, or the lead answers a decision the summary lists, rewrite the summary and the affected sections in one body edit. An appended `ob note` alone is not enough.

Write the summary before `ob spinoff check`. A later update still happens: it voids the `go`, so run Measure twice again before any new dispatch. A ticket that already has `## Drilled` but no summary gets one only when you next change its plan, in that same edit. When the lead asks about a drilled ticket that has no summary, put one in your reply only and leave the body unchanged.

## Every dispatched ticket has `## Done when`

Write each acceptance item as a Markdown task, `- [ ] <criterion and proof>`. Leave the boxes empty. The sentinel checks them against evidence at the gate.

Builders need clear definitions of done, goals they must reach so they can sign the work off. With UX it is harder, but there is still a "this is complete" sound-off.

- Give each PR its own outcome and verification steps. Name what can roll back together and any prerequisite that must stay in place.
- Each item is answerable yes or no by someone who did not write the ticket, and says how it is checked: a test, a command, something to look at, or a named person's yes.
- It describes the outcome for whoever uses what the ticket ships. A test counts when it asserts that outcome; "Story, Gallery entry, test" and "shots read in the PR" only prove something exists.
- **Every item can be ticked from the builder's worktree, with the access the builder has.** No item that needs outside access (a token the builder lacks, a third-party dashboard), a founder's call, a re-baseline on main, or an N-run loop whose failures can come from outside the change (scope the loop to the files the ticket touches). A numeric target ("under 10 s") needs a measured baseline in `## Drilled` showing it is reachable. Anything else is an architect post-land item, named as one, or its own ticket. This was the largest group of audited misses (8 of 28), and most were admitted in the PR, where the only choices left are a follow-up or throwing the work away.
- **A new check is seen failing.** A ticket that adds a lint rule, guard test, hook or static check has an item for it: the check fails on a real past mistake (where there is none, the fix reverted or a broken variant in scratch) and passes on the change, with both outputs in the PR.
- "Gate green" is required on every ticket and does not count towards the section.
- An investigation says what ends it: naming the cause, a fix, or a written report.
- When the plan changes, rewrite the section. A note appended below an old brief does not change what passes.
- The brief lives on the ticket, and an `## Acceptance` section moves under this heading at its next dispatch.

**UX states which of three layers applies to each item:**

1. **Measured**, for anything that can be: "no sideways scroll at 390px", "body text contrast at least 4.5:1", "the save button's box stays inside the viewport".
2. **Look list:** page, width, theme and state, each with what must be true when you look: "at 1440px on `/plans`, in both themes, there is no empty right third". Use a real device when the bug or surface is device-specific (one fix once took three tickets because the check was the DOM and the bug showed only on the iPad).
   **A UI item names the component in its real slot, not alone in a story, in both schemes, with the site's theme toggle set against the system setting, and a second capture of the same commit showing no change.**
3. **Taste:** what is left, as a specific question with a named person who answers it and what happens on a no: "The lead: does the empty state read as finished? On a no, the wording goes back to the builder." "Needs to wow" is fine as a goal when the ticket names who decides.

**The sound-off.** The builder writes `## Done check` in the handoff report on the ticket, except on private omnibus where it goes in the PR body (`ob-spinoff`). Whoever gates reads it and signs off in the `ob close --note` (`ob-land`, step 5). A ticket closed without being built says so in that note: cut, merged into another, or not needed. One closed with an item unmet names the item and whose call that was, or its follow-up ticket.
