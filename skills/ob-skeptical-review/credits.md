- **Disable fallback for review legs.** `review-leg.ts` already reruns a reader that ends on a credit or quota error on its route's
  fallback reader (`ob review readers fallback <leg> <other>`), then that reader's, skipping one with the same (kind, model),
  and says so on stderr. `ob review run` sets `OB_REVIEW_NO_FALLBACK=1`, so each of its seats makes one attempt. Set it on a leg you run by hand too, so no fallback stands in. No reader has a fallback by default. A reader's credit error is recorded as a credit hit in `models-state.json` against the active models profile (the `profile` that `ob review readers --json` prints), as a spinoff's is; `ob models show --json` carries it as `credit_hits`, and `ob models list` marks the profile when it is in this machine's models file. A leg given as a bare model id is no reader of any profile and records none. For `agy` (`antigravity:` legs), quota, rate limit, `RESOURCE_EXHAUSTED`, `429` or a JSON `status` other than `SUCCESS` with such text triggers the same fallback. The rule below applies only once the leg has exited non-zero after that.
- **Out of credits rule.** Use the live ordered reader list for the row score. The first build reader is required. For answer rounds follow the driver’s required participants. Determine whether the actual reader is paid separately from its position. When a required paid reader
  exits non-zero, it is `skipped (no credits)` and not `failed` only if its stderr carries
  `review-leg: <leg>: out of credits on every reader tried`, the line `review-leg.ts` prints when the leg ended on a credit error. The review carries on with the readers that ran, and the land is not blocked. Without that
  line the leg is an ordinary `failed` as above and no ticket is filed. That line decides, so do not match on
  `Insufficient account funds` or rate-limit output yourself. A paid optional leg skipped this way reports
  `skipped (no credits)` and files nothing.
  - **Log the owed review.** Only required paid readers skipped with the explicit exhausted-credit marker above incur debt. When recording the result, file one ticket on the reviewed project covering all such readers for that ticket:
    `ob add "Owed review: <ticket>, <readers>" --project <project> --priority medium --tag review-owed --body "<body>"`
    The body names the ticket, the branch (the PR may not exist yet: round 1 usually runs before `gh pr create`, so
    the architect finds the PR by `gh pr list --state all --search <ticket>`), the readers owed (the paid ones), the
    round they missed, and the review kind: skeptical review, or hill climb with its kit path. The body also says
    "the architect pays this back under Owed reviews, not through `ob spinoff`". Note the ticket's ref.
  - A reader skipped for independence (`skipped (builder)`) is not owed and files nothing.
  - **Paying it back** is the architect's: `skills/ob-architect` (Step 0 and the queue pass) runs the owed readers again and
    closes the ticket once they run; a leg whose stderr still carries the out-of-credits line leaves it open.
- **Paid legs:** a paid leg runs only when `ob review readers --complexity <n> -q` prints it for the
  range. Apply the same required or secondary rules as for other readers in that position. It is never borrowed from another range. The owner turns it on for a
  range only while the account is funded.
