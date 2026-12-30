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
Locate candidates by timestamp in `ob show <parent>` and verify each against the spike’s saved note text or identifiers. Stop on uncertain authorship. Save the verified notes in a private temporary file. Include only those notes and their corrections in the brief. For a notes-only spike omit the report line. From round two append each leg’s own prior findings and answers to its brief before launching it. Never share another leg’s feedback. Check each output individually. A missing input or failed leg cannot count as clearance.

Use Bash. Set the round and paths below. Keep each new output directory for the next round. Before a rebuttal, save each leg’s answers in the previous directory as `$leg.answers` alongside its original `$leg.txt`. Use a fresh directory for each run. Fetch first because readers cannot.

```bash
R=~/.claude/skills/ob-skeptical-review
D=$(mktemp -d "${TMPDIR:-/tmp}/claims.XXXXXX") || exit 1
echo "Review directory $D"
round="<1, 2 or 3>"
case "$round" in 1|2|3) ;; *) exit 1 ;; esac
previous="<previous round directory>"
C="<row complexity or 5>"
git fetch origin || exit 1
SHA=$(git rev-parse origin/main) || exit 1
legs=$(ob review readers --complexity "$C" -q) && [ -n "$legs" ] || { echo "ob review readers failed: report the review as blocked" >&2; exit 1; }
for leg in $legs; do
  { sed '/^\*\*The brief recipe/,$d' "$R/claims.md" || exit 1
    echo "Ref: check every claim against origin/main at $SHA (git show $SHA:<path>)."
    echo "Scope: the claims below; read only the files they name, at that sha."
    echo; echo "## The report"; cat "<requested report path>" || exit 1
    echo; echo "## The notes on the parent"; cat "<verified spike notes file>" || exit 1
    if (( round > 1 )); then
      echo "## Your prior findings and the answers"
      test -s "$previous/$leg.txt" && test -s "$previous/$leg.answers" || exit 1
      cat "$previous/$leg.txt" "$previous/$leg.answers" || exit 1
    fi
  } > "$D/$leg.brief.md" || exit 1
done
pids=()
for leg in $legs; do
  OB_REVIEW_NO_FALLBACK=1 bun "$R/review-leg.ts" "$leg" < "$D/$leg.brief.md" > "$D/$leg.txt" 2>&1 &
  pids+=("$!")
done
failed=0
for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
if (( failed )); then echo "Check failed legs before handoff" >&2; exit 1; fi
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
