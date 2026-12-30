### Owed reviews

Runs on Step 0 and on every queue pass. Owed tickets are filed under ob-skeptical-review's Out of credits rule.

1. `ob list --open --tag review-owed --project <project>`. Nothing open means nothing to do.
2. For a PR review ticket: `gh pr diff <n>` (merged or not), one brief in the ob-skeptical-review shape with no
   earlier readers' results, and only the owed readers through `review-leg.ts`. Each real stupid or overboard finding
   becomes its own fix ticket on that project.
   For a hill-climb ticket: verify the saved reader pair under [hill climb step 3](../ob-ux-hill-climb/SKILL.md) before resuming the leg on the same kit, running only the readers it missed in the round they missed,
   then follow step 4’s recovery branch. Never replace a successful answer. The resumed leg's rows replace its provisional rows (the one exception to
   step 7's append rule). Reuse its open fix tickets and re-score ticket. If the resumed leg ends the climb, close that
   re-score ticket and any fix ticket that is no longer needed.
   Either way, if an owed reader's leg's stderr still carries `review-leg: <leg>: out of credits on every reader tried`, stop here; the ticket stays open.
3. Close the owed ticket with the scores and any fix tickets, or `no findings`:
   `ob close <ref> --note "<reader: score; fix tickets <refs> | no findings>"`. If the reader still fails for any other
   reason, leave the ticket open and report it.
