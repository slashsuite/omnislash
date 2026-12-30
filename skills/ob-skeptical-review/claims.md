## Claims review (spikes)

Review every claim in the requested report, if any, and only the parent notes this spike wrote, including corrections before spike handoff.

**The stance.** Every claim in the report and the notes is wrong until evidence clears it. A reader reports
one of three findings, each with the claim quoted:

- `wrong:` a file:line, symbol, behaviour or count that the code at the brief's sha contradicts. Quote what
  is actually there (`git show <sha>:<path>`).
- `unbacked:` a number or result whose command and output are not in the report or the worktree. Readers
  cannot re-run anything (`READ_COMMANDS` in `review-leg.ts`), so they only look for the cited output; a
  number with no output beside it is unbacked, however plausible.
- `leap:` a recommendation or draft ticket that the evidence above it does not support. Name the step
  that is missing.

On a rebuttal brief (round 2 on) it first answers each prior finding, one line each, `accepted` or
`rejected: <the evidence the answer misses>`. Then `ok` (say how many claims were read) or the findings, at most
~8, `wrong` first, and `score: N/10`.

**The brief recipe.** The legs `ob review readers --complexity <n> -q` lists (How to run), each through
`review-leg.ts` with its own brief file; `review-leg.ts` does not change. A claims review is not
`ob review run`: it runs no gate and no escalation, so it never adds an extra reader (and never a model `ob review readers --complexity <n> -q` does not print for the range).
Identify the spike’s notes by timestamp in `ob show <parent>`. Include only those notes and their corrections in the brief. For a notes-only spike omit the report line. From round two append each leg’s own prior findings and answers to its brief before launching it. Never share another leg’s feedback. Check each output individually. A missing input or failed leg cannot count as clearance.

Fetch first, because readers cannot:

```bash
R=~/.claude/skills/ob-skeptical-review
D="${TMPDIR:-$HOME/.cache/tmp}"; mkdir -p "$D"
C="<row complexity or 5>"
git fetch origin || exit 1
SHA=$(git rev-parse origin/main) || exit 1
legs=$(ob review readers --complexity "$C" -q) && [ -n "$legs" ] || { echo "ob review readers failed: report the review as blocked" >&2; exit 1; }
for leg in $legs; do
  { cat "$R/claims.md" || exit 1
    echo "Ref: check every claim against origin/main at $SHA (git show $SHA:<path>)."
    echo "Scope: the claims below; read only the files they name, at that sha."
    echo; echo "## The report"; cat "<requested report path>" || exit 1
    echo; echo "## The notes on the parent"; cat "<verified spike notes file>" || exit 1
    # For rebuttals also include this leg’s saved findings and answers here.
  } > "$D/review-<spike>-$leg.brief.md" || exit 1
  OB_REVIEW_NO_FALLBACK=1 bun "$R/review-leg.ts" "$leg" < "$D/review-<spike>-$leg.brief.md" > "$D/review-<spike>-$leg.txt" 2>&1 &
done; wait
```

With no report, the notes alone are the brief. A leg's recorded `diffSize` is the spike branch's diff and
means nothing for a claims review; ignore it. Skipped and failed legs are reported as for a diff review.

**Rounds.** Fix or strike each finding, then run the next round with the rebuttal pass above, at most 3
rounds as for a build. A claim in the report is fixed by editing the report. A claim in a note is fixed by
a new `ob note <parent>` that corrects or withdraws it (a note cannot be edited), and the next round's brief
carries it. The spike hands off with `claims-review: <N> cut, 0 open (<leg>: <a>, <leg>: <b>)` in `--note`,
naming every leg, for example `claims-review: 3 cut, 0 open (<leg>: 3)` (`ob-spinoff`, the spike
paragraph). The handoff refuses a spike without that line or with open findings. It reads the last such line in
the note and `--report` together, report last, so a report that records earlier rounds ends on the final one.
