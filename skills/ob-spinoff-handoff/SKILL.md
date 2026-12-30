---
name: ob-spinoff-handoff
description: >
  Human hands an interactive spinoff to the sentinel to gate. Triggers:
  /ob-spinoff-handoff, /ob-spinoff-done (old name, still works), spinoff
  handoff, spinoff done, hand this to the sentinel, declare this spinoff
  finished. Not for one-shot builds (those end with a recorded verdict) and not
  itself a merge: after it, the SENTINEL gates and merges the PR.
argument-hint: "[ticket|spinoff-id]"
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

**Builds only.** For a spike, the builder uses `ob spinoff handoff` after claims review. The row stays `building`. The owner accepts, drops or gives feedback through the architect whether or not there is a report PR. This gesture cannot authorize spike closure.

A build (`ob spinoff`) is finished when the HUMAN says so. This skill is that gesture. It runs `ob spinoff handoff`, which moves the row to **handed-off**. That handoff is the human land yes: a `needs-human` build is handed off with `--owner-yes`, and then lands. A `blocked`, `partial` or missing verdict still does not land. It does not merge by itself: the builder never merges its own PR; the sentinel gates and merges it once the row is handed off (`skills/ob-land`). This is step (d) of the builder's finish sequence in `skills/ob-spinoff/SKILL.md` §4: the human runs it in place of the builder when the verdict is `needs-human`, or whenever the owner declares the spinoff finished.

**Where the verdict is, by repo kind:** on private omnibus it is the `State:` line in the final commit and the PR body; on every other repo, OmniSlash included, it is recorded on the row with `ob spinoff state` and read with `ob spinoff gateable` or `ob spinoff show`, and nothing of it is in a commit or the PR.

**One word per step:** the builder's verdict is `landable`, the human's gesture is `ob spinoff handoff` (row `handed-off`), and the sentinel's PR merge makes the row `landed`. The old spellings (`/ob-spinoff-done`, `ob spinoff ready`, `State: ready`) stay accepted as aliases; the output always uses the new words.

## Steps

1. Resolve the target: `$ARGUMENTS` if given (ticket or spinoff id), else this worktree/branch. The ticket may be the item's per-project ref (`ABC-12`), an alias a move left, or its legacy number. Resolve any row to its ticket with `ob spinoff show`, then check `ob show <ref>`. For a `spike`, stop here before step 2. Refer the decision to the architect under Spikes. Never run this build handoff or pass `--owner-yes` for a spike.
2. Apply the [acceptance identity check](../ob-acceptance-review/SKILL.md#verify-before-handoff-and-merge) before handing off. Match the owner's decision to the current row, branch and open PR head. Outside private omnibus only, a scan or measurement with no commit ahead of main may lack a PR. Verify the unchanged HEAD, row verdict and measured results against the approved work. On private omnibus stop if no build commit carries the verdict. Never borrow a verdict from main. Stop on a mismatch or an ambiguous row. Outside private omnibus use `ob spinoff handoff <ref> --report <file>` with the builder's absolute report path from §4 of `ob-spinoff` (`$HOME/.local/state/ob/handoffs/<project>/<row-id>/report.md`). Verify the saved scope block when declared, Done check and skeptical review (the no-diff entry for a permitted scan or measurement) belong to this build. If missing or in doubt, stop and ask the builder for the original evidence. On private omnibus require the open PR and check its evidence and verdict against the build commit. Omit `--report`. Add the applicable flags below before running the command.
   **Do not pass `--no-note` here**: this is a builder's (or the human's) declaration, and the note is
   the handoff the sentinel reads. `--no-note` exists for the sentinel stamping on the human's behalf in
   `ob-land`, where the note would go to the sentinel's own thread.
   **A `needs-human` build needs `--owner-yes`**, or the command refuses and nothing is handed off. Pass it when the owner
   ran this skill or said yes to this build, also when you are a role stamping on the owner's behalf. A builder never passes it on its own.
2a. **CI must have passed.** With an open PR for the branch, `ob spinoff handoff` reads its checks and refuses a pending
   or failing PR, a PR head that is not the branch HEAD, and a `gh` it cannot read (`COULD NOT READ CI`). Follow `ob-babysit-pr` for CI waits. In T3 use the native watch and end the turn. On a wake recheck from step 1. Return failures to the builder and obtain fresh approval for a changed head. A pending PixelSlash status is a review the sentinel owes, not
   CI: it is not waited on, and the handoff goes through naming it as `PixelSlash review owed:`; a failed one still refuses (PixelSlash is a review, not CI: `ob-babysit-pr`). This applies to the human's `/ob-spinoff-handoff`
   too. `--ci-unchecked '<why>'` is the override: it hands off anyway and puts the reason on the ticket's trail and in the readying
   note, use it only when CI truly cannot be read or waited for, never to get past a red or running check. The guard does not enforce that (the recorded reason is the control), so the sentinel sees `ci: UNCHECKED` and judges it.
3. Pass `--note '<one line>'` when you have one: that is the **decision record** on the ticket's trail
   (`ob show <ticket>` prints it), separate from the readying note the sentinel receives. Optional: the
   handoff is recorded either way.
3a. **Rate the tier, if you built the work.** Pass `--tier-fit <lower|right|higher> --tier-fit-why '<one line>'`,
   candidly: `lower` = a cheaper tier would have done it, `right` = it fit, `higher` = you struggled, needed retries
   or guessed. Overstating difficulty wastes money, so do not rate up to look thorough. When relaying, use the builder's supplied rating and reason. Request them if missing. Never guess.
4. After a successful same-SHA re-handoff [notify the sentinel explicitly](../ob-acceptance-review/SKILL.md#same-head-corrections). Print the command's report as-is. It already names ticket, branch, worktree, the verdict (from the row, or omnibus's last `State:` line) with its reason on one marked line (`🙋 needs you: …`), `landable: yes`, `next:      the sentinel gates and merges the PR (the handoff is the human yes)`, and the line that says whether the **readying note was queued for the sentinel** (it is stored in the sentinel's inbox and queued into its open run, or a sentinel run is started whose brief lists it) (`note:      queued for <sha7> on <thread id>`: T3 does not report a dropped repeat, so this is never "told"), was a **named skip** (`<project> is in no team: ob t3 team join <team> <project>, then ob role start <team> architect`, or a headless row), or failed (a warning naming why, exit 1; the stamp stands and the note waits unread in the sentinel's inbox, never sent to the architect instead). The note carries this builder's `readying` register text, so make sure that text is the real handoff before you run this.
5. For a PR the sentinel gates and merges (it reads CI's `gate` on the head SHA and runs the local-only checks, not a re-run of typecheck and test). The command released the builder's `ticket:`/`worktree:` holds (never an `architect-*` hold); the builder stops (it runs no `gh pr merge`, deploy or `ob close`), and the sentinel loads `ob-land` and runs its gating steps for the PR the builder opened: verify the head, pin the guarded squash and follow step 5 for deployment and closure. OmniSlash main deploys automatically when enabled. The approved handoff satisfies the owner requirement. For an eligible PR-less scan the sentinel verifies the report and ticket criteria without a merge or deploy.

If the command refuses because the worktree is dirty, print the dirty paths and stop. Do not invent a commit. The owner commits, then hands off again. It also refuses when that worktree **does not exist**, or when the row has **already landed** (`nothing to gate; <ticket> landed as <sha>`) and both mean no handoff and no note: a woken builder announcing merged work to the sentinel is the hazard those guards close, so never work around them. (One exception you do not have to do anything about: re-running `handoff` on a row already `handed-off` while its checkout is gone still releases the builder's leftover holds and skips the announce.) If it refuses (`not building`, `no building spinoff matching`), say so and stop. Do not invent a row.
