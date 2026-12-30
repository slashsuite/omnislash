---
name: ob-spinoff-handoff
description: "Explicit approval or manual handoff of an interactive build to the Sentinel. Use /ob-spinoff-handoff for a needs-human decision or a requested handoff. Landable builds normally hand off automatically."
argument-hint: "[ticket|spinoff-id]"
---

Follow [team and communication rules](../ob-cli/team.md).

**Builds only.** For a spike, the builder uses `ob spinoff handoff` after claims review. The row stays `building`. The lead accepts, drops or gives feedback through the architect whether or not there is a report PR. This gesture cannot authorize spike closure.

**Two ways to hand off.** The Builder hands off `landable` work after [the required checks](../ob-spinoff/SKILL.md#4-finish-sequence-the-single-completion-path). The lead can also request a manual handoff. Only `needs-human` requires explicit approval for this exact build. A missing, `blocked` or `partial` verdict cannot advance. Jasper normally routes a team handoff to the Sentinel for verification. For a scoped token follow the dispatching thread route. Check the actual delivery result below.

**Where the verdict is, by repo kind:** on private omnibus it is the `State:` line in the final commit and the PR body; on every other repo, OmniSlash included, it is recorded on the row with `ob spinoff state` and read with `ob spinoff gateable` or `ob spinoff show`, and nothing of it is in a commit or the PR.

The verdict describes readiness. The handoff records the transfer. Only verified delivery closes the work. Existing CLI aliases `ob spinoff ready` and `State: ready` remain compatible where applicable.

## Steps

1. Resolve the target: `$ARGUMENTS` if given (ticket or spinoff id), else this worktree/branch. The ticket may be the item's per-project ref (`ABC-12`), an alias a move left, or its legacy number. Resolve any row to its ticket with `ob spinoff show`, then check `ob show <ref>`. For a `spike`, stop here before step 2. Refer the decision to the architect under Spikes. Never run this build handoff or pass `--owner-yes` for a spike.
2. For an authorized PR-less [outage handoff](../ob-land/outage.md), apply its candidate, saved report and local gate substitutions throughout these steps, including private omnibus. Otherwise require the usual PR except for eligible scans and measurements. Apply the [acceptance identity check](../ob-acceptance-review/SKILL.md#verify-before-handoff-and-merge) before handing off. Match the lead's decision to the current row, branch and open PR head. Outside private omnibus only, a scan or measurement with no commit ahead of main may lack a PR. Verify the unchanged HEAD, row verdict and measured results against the approved work. On private omnibus stop if no build commit carries the verdict. Never borrow a verdict from main. Stop on a mismatch or an ambiguous row. Outside private omnibus use `ob spinoff handoff <ref> --report <file>` with the builder's absolute report path from §4 of `ob-spinoff` (`$HOME/.local/state/ob/handoffs/<project>/<row-id>/report.md`). Verify the saved scope block when declared, Done check and skeptical review (the no-diff entry for a permitted scan or measurement) belong to this build. If missing or in doubt, stop and ask the builder for the original evidence. On private omnibus outside that outage require the open PR and check its evidence and verdict against the build commit. Omit `--report`. Add the applicable flags below before running the command.
   **Do not pass `--no-note` here**: this is a builder's (or the lead's) declaration, and the note is
   the handoff the sentinel reads. `--no-note` exists for the sentinel stamping on the lead's behalf in
   `ob-land`, where the note would go to the sentinel's own thread.
   **A `needs-human` build needs `--owner-yes`**, or the command refuses and nothing is handed off. Use it only after the lead explicitly approves this revision through this skill or a verified planning-thread relay. The Builder may supply it personally only on that relay. A request for status or a previous revision's approval never qualifies.
2a. **CI must have passed.** With an open PR for the branch, `ob spinoff handoff` reads its checks and refuses a pending
   or failing PR, a PR head that is not the branch HEAD, and a `gh` it cannot read (`COULD NOT READ CI`). Follow `ob-babysit-pr` for CI waits. In T3 use the native watch and end the turn. On a wake recheck from step 1. Return failures to the builder and obtain fresh approval for a changed head. A pending PixelSlash status is a review the sentinel owes, not
   CI: it is not waited on, and the handoff goes through naming it as `PixelSlash review owed:`; a failed one still refuses (PixelSlash is a review, not CI: `ob-babysit-pr`). This applies to the lead's `/ob-spinoff-handoff`
   too. `--ci-unchecked '<why>'` is the override: it hands off anyway and puts the reason on the ticket's trail and in the readying
   note, use it only when CI truly cannot be read or waited for, never to get past a red or running check. The guard does not enforce that (the recorded reason is the control), so the sentinel sees `ci: UNCHECKED` and judges it.
3. Pass `--note '<one line>'` when you have one: that is the **decision record** on the ticket's trail
   (`ob show <ticket>` prints it), separate from the readying note the sentinel receives. Optional: the
   handoff is recorded either way.
3a. **Include the Builder’s tier rating for every build.** Pass `--tier-fit <lower|right|higher> --tier-fit-why '<one line>'`,
   candidly: `lower` = a cheaper tier would have done it, `right` = it fit, `higher` = you struggled, needed retries
   or guessed. Overstating difficulty wastes money, so do not rate up to look thorough. When relaying, use the builder's supplied rating and reason. Request them if missing. Never guess.
4. After a successful same-SHA re-handoff [notify the sentinel explicitly](../ob-acceptance-review/SKILL.md#same-head-corrections). Print the command's report as-is. Distinguish a recorded handoff from notification delivery. Report the actual recipient and whether the readying note was queued, skipped or left unread. A failed notification can leave the stamp in place. Verify the row before retrying. A queued note does not prove it was read.
5. For a PR the sentinel gates and merges (it reads CI's `gate` on the head SHA and runs the local-only checks, not a re-run of typecheck and test). The command released the builder's `ticket:`/`worktree:` holds (never an `architect-*` hold); the builder stops (it runs no `gh pr merge`, deploy or `ob close`), and the sentinel loads `ob-land` and runs its gating steps for the PR the builder opened: verify the head, pin the guarded squash and follow step 5 for deployment and closure. OmniSlash main deploys automatically when enabled. For `needs-human`, verify the approval applies to the handed-off revision. For an eligible PR-less scan the sentinel verifies the report and ticket criteria without a merge or deploy.

If the command refuses because the worktree is dirty, print the dirty paths and stop. Do not invent a commit. Return the dirty paths to the Builder for resolution and fresh checks before another handoff. It also refuses when that worktree **does not exist**, or when the row has **already landed** (`nothing to gate; <ticket> landed as <sha>`) and both mean no handoff and no note: a woken builder announcing merged work to the sentinel is the hazard those guards close, so never work around them. (One exception you do not have to do anything about: re-running `handoff` on a row already `handed-off` while its checkout is gone still releases the builder's leftover holds and skips the announce.) If it refuses (`not building`, `no building spinoff matching`), say so and stop. Do not invent a row.
