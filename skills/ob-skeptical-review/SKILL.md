---
name: ob-skeptical-review
description: "Adversarial pass on a builder's diff. The readers presume every changed line is wrong (buggy, stupid or overbuilt) and clear a line only when they can show it is right. Triggers: skeptical review, adversarial review, council, overkill, overboard, YAGNI on this diff, spinoff self-review. Not Standards, not Spec, not nits, not CodeRabbit."
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# Skeptical review

A **subagent** pass on `git diff main...HEAD` (or the PR diff).

## The stance: every line is wrong until shown right

The reader starts from the presumption that **every added or changed line in the diff is wrong**, and the builder has
to be proven right, not the other way round. Go through the diff line by line, hunk by hunk. For each line, try to break
it: what input, state, caller, race, error path or platform makes it do the wrong thing? Is it needed at all? Is it in
the right place? A line is cleared only when you can say, in your head, why it is correct, needed and in the right
place. Do not skim a hunk because it looks routine; routine lines are where the bugs the builder stopped looking at sit.
Read the surrounding code and the callers a line depends on before clearing it.

Each line that is not cleared is one of three findings:

1. **wrong**: it does the wrong thing. A bug, a wrong condition, an off-by-one, an unhandled error or empty case, a
   race, a broken must-still-work, a test that passes without proving the behaviour.
2. **stupid**: it works but is the wrong move (wrong layer, duplicate, fights an existing seam).
3. **overboard**: it should not exist, or should be much smaller, for this ticket (extra files, extra abstraction,
   extra tests, extra API for a one-line job).

**The presumption is where you start, not what you report.** A finding counts only with evidence: for `wrong`, the
concrete failure (these inputs or this state, then this wrong result); for `stupid` and `overboard`, the `file:line`
and the simpler move. A suspicion you could not turn into evidence after reading the code is not a finding; leave it
out, or name it once as `unproven:` with what would settle it. Inventing findings to look adversarial costs a review
round and the builder's time (review cost), and a reader that does it is noise.

**A `wrong` finding carries a command that shows it.** Give the failing test, or the exact command and input, that makes the wrong result appear on the worktree under review. Readers are read-only, so the builder runs it before fixing or rebutting: a command that does not show the wrong result there turns the finding into `unproven`, and the builder says so in its answer for the next round. Only where no command can show it (a race, a check that cannot fail), a code trace that quotes each file line it rests on counts. For a check nobody has seen fail, the evidence is the new check's `file:line` and where you looked for the proof: the diff, the ticket and the commit messages. A `wrong` finding with none of these is `unproven` from the start.

Not style. Not nits. Not "add coverage for completeness." Not "extract this for cleanliness."

## Always check

These count as **stupid**, **overboard** or, where marked, **wrong** in any repo on the standard stack
(`STANDARD-STACK.md` in your `ob-new-project` skill):

- **Test bloat** (overboard). A test that duplicates a higher layer's coverage: a unit test for a path an
  integration test already drives, an e2e for an edge case, many near-identical cases where one shows the
  behaviour. Name the tests to cut.
- **A smoke test that is not isolated** (stupid). It runs as a real user, writes rows without `is_smoke`,
  accumulates rows on repeat runs, sends to a real recipient, or carries credentials in the repo. Also: a
  new report, dashboard, count, listing or billing query that skips the `real()` filter, or that has not
  joined the exclusion test.
- **A payment path that can be reached unguarded** (stupid). A charge, payout or refund call that does not
  go through `guardedPayment`, a smoke test that needs live keys, or a "smoke" test that makes a real charge.
- **A check nobody has seen fail** (wrong). A new lint rule, guard test, hook or static check with no proof in the diff, the ticket or a commit message that it fails on a real past mistake (where there is none, the fix reverted or a broken variant in scratch). A check that cannot fail gates nothing.
- **A new lint or type suppression** (stupid). An added `eslint-disable`, `oxlint-disable`, `@ts-ignore`, `@ts-expect-error` or `biome-ignore`. Look up the rule: if it catches real bugs, the fix is the code, not the suppression. One stays only when the rule is wrong for that line, with the reason on the line.
- **A comment that narrates or apologises** (stupid). A comment that restates the code, a banner, commented-out code, or a "temporary", "do not remove" or "fine for now" note about our own code: delete it, or fix what it excuses. Kept: licence headers, a quirk of a vendor or platform we cannot change, public API docs, a link to the issue behind a constraint.
- **What the linter cannot see** (stupid). New exports that nothing imports, and a catch that swallows
  the error (holds only a comment, or logs and carries on where the caller needed to know).

## Which models

**The owner picks the readers, their models and how many run per complexity range.** The owner sets them on the dashboard's **Models** page (`/models`) or with
`ob review readers set|rm|range`; both write the server's setting, so every machine reads the same
set. The ranges cover complexity 1-10 (OS-175; the old simple, medium and complex tiers are 1-3, 4-6 and 7-10).
`ob review readers --complexity <n> -q` prints the legs a row scored n can run, one per line; `ob review run` (How to
run) starts the first and, only when round 1 calls for it, adds one more reader from the same list (never a model `ob review readers --complexity <n> -q` does not print for the range, OS-247). Which readers run, on which model, and on which ranges is configuration, never this skill: run what `ob review readers` prints, and do not assume a reader or a range from memory (OS-238). OpenCode is no longer a review runner: a reader or model id
on `opencode:`, `opencode/` or `opencode-go/` is refused by name and never runs.

How the readers run:

- **A Claude reader** (run by `claude -p` through `review-leg.ts`) passes no `--effort`. **No Claude reader runs a review on `high` or above unless the owner explicitly asks for it.**
- **A Codex reader** (`codex:<model>`) runs ephemeral `codex exec` in the read-only sandbox. The leg disables web search, apps, plugins, hooks, browser, computer use, image generation, subagents and all effective MCP servers. It prints the last answer and records usage from JSON events.
- **An Antigravity reader** (`antigravity:<model>`) runs through `agy --sandbox`.

`deepseek` and `luna` are retired (OS-206): they are no longer part of the review setup. A models profile, `review_readers`, or a leg named on the command line that names either (or a model id that does) is refused with a clear message, and no leg runs them.

A reader the owner left on is run (choosing is the owner's).

Every leg run is recorded: `review-leg.ts` writes one line per attempt (wall time, model, diff size, exit, tokens where the tool leaves them) to `review-legs.jsonl` beside the models file, and `ob models legs` prints the trend per model per day. Run the leg from your rebased worktree so the diff size is right.

- **Where a leg's model comes from.** `review-leg.ts` names no model (OS-295). It takes a reader name or a model id.
  A reader name runs on the model `ob review readers --json` gives it (the active profile's `review` in `model_routes`
  with the local models file laid over it, else ob's defaults) and prints `review-leg: <leg> runs <model> (review readers)`
  on stderr; a name the readers do not hold fails, naming `ob review readers`. A model id any route prints
  (`ob models get <route>`: `claude-*`, `claudeAgent:<model>`, `antigravity:<model>`, `codex:<model>`) runs on that
  model. A `codex:` model runs through Codex, an `antigravity:` model runs through `agy`, a `claude-*`, `claudeAgent:` or `claude:` model through claude, and
  any other provider is refused by name (an OpenCode one as a removed runner), never sent to claude. If the readers cannot be read (API down) the leg fails by name; report it as failed.
- **Skip (independence).** If the builder itself ran a reader's model, that leg is skipped and reported as
  `+ <leg>: skipped (builder)`; do not add a fallback reader in its place. The **required leg** is the first leg `ob review readers --complexity <n> -q` prints, the round-1 reader `ob review run` starts; any other leg is secondary. The required leg is never skipped on this rule, and a secondary leg is skipped only when the builder ran that leg's own model (on a range with two legs, a builder on one still gets the other independent reader; with the other down, the unavailable rule below applies).
- **Failure.** A failed leg ends on one stderr line, `review-leg: <leg> failed: exit <n>: <reason>`. Copy its `exit <n>: <reason>` into the review line: `+ <leg>: failed (exit <n>: <reason>)` (`+ <leg>: failed (exit 1: model <model> unavailable)`), never a bare `failed`. It is never retried around and
  never blocks the land; the review still stands on the readers that ran. A required leg failing is handled by the unavailable
  rule below.
- **Fallback first.** `review-leg.ts` already reruns a reader that ends on a credit or quota error on its route's
  fallback reader (`ob review readers fallback <leg> <other>`), then that reader's, skipping one with the same (kind, model),
  and says so on stderr. `ob review run` sets `OB_REVIEW_NO_FALLBACK=1`, so each of its seats makes one attempt. Set it on a leg you run by hand too, so no fallback stands in (OS-247). No reader has a fallback by default. A reader's credit error is recorded as a credit hit in `models-state.json` against the active models profile (the `profile` that `ob review readers --json` prints), as a spinoff's is; `ob models show --json` carries it as `credit_hits`, and `ob models list` marks the profile when it is in this machine's models file (OS-299). A leg given as a bare model id is no reader of any profile and records none. For `agy` (`antigravity:` legs), quota, rate limit, `RESOURCE_EXHAUSTED`, `429` or a JSON `status` other than `SUCCESS` with such text triggers the same fallback. The rule below applies only once the leg has exited non-zero after that.
- **Out of credits rule.** No required reader is paid, so a paid
  leg out of credits reports `skipped (no credits)` and files nothing; the owed-review
  steps below apply only if a paid reader is made required again. When a required paid reader
  exits non-zero, it is `skipped (no credits)` and not `failed` only if its stderr carries
  `review-leg: <leg>: out of credits on every reader tried`, the line `review-leg.ts` prints when the leg ended on a credit error. The review carries on with the readers that ran, and the land is not blocked. Without that
  line the leg is an ordinary `failed` as above and no ticket is filed. That line decides, so do not match on
  `Insufficient account funds` or rate-limit output yourself. A paid optional leg skipped this way reports
  `skipped (no credits)` and files nothing.
  - **Log the owed review.** Each skipped review files one ticket, on the reviewed repo's project, in the same step that
    records the result. One owed ticket per reviewed ticket, covering every reader it is owed:
    `ob add "Owed review: <ticket>, <readers>" --project <project> --priority medium --tag review-owed --body "<body>"`
    The body names the ticket, the branch (the PR may not exist yet: round 1 usually runs before `gh pr create`, so
    the architect finds the PR by `gh pr list --state all --search <ticket>`), the readers owed (the paid ones), the
    round they missed, and the review kind: skeptical review, or hill climb with its kit path. The body also says
    "the architect pays this back under Owed reviews, not through `ob spinoff`". Note the ticket's ref.
  - A reader skipped for independence (`skipped (builder)`) is not owed and files nothing.
  - **Paying it back** is the architect's: `skills/ob-architect` (Step 0 and the queue pass) runs the owed readers again and
    closes the ticket once they run; a leg whose stderr still carries the out-of-credits line leaves it open.
- **Paid legs:** a paid leg runs only when `ob review readers --complexity <n> -q` prints it for the
  range, and then it runs like any other secondary leg. It is never borrowed from another range. The owner turns it on for a
  range only while the account is funded.
- **A leg unavailable** → review readers are exactly what `ob review readers --complexity <n> -q` prints for the range (OS-238), so an unavailable reader is never stood in for by a model it does not print for the range, by a configured `fallback` or by a hand-run pass (OS-248). When the required leg or every leg is unavailable, wait for the reader and retry: run `ob review run` (or the leg) again once it answers, and until it does the leg is reported `failed` with its reason; the report says so. A failed secondary leg is reported `failed` with its reason and does not block the land (Failure, above). The review is never skipped and never stamped
  `needs-human` for want of a reviewer.
- **Independence, not consensus.** Each leg gets the **same shared part of the brief** and the **same diff**, and
  from round 2 only its **own** previous findings and answers (How to run), with **no knowledge of the others'
  findings**: showing a later model an earlier list is how several reviews become one review with several names.
- **Merge the lists yourself.** Findings that **agree** get one line saying which legs raised them.
  The readers stay blind to each other; agreement is read off the independent lists, at no cost. The council trial
  (a 2026 trial of these merge rules against a council vote) is the evidence for each rule here:
  - **Rank by agreement.** Order the merged list by how many legs raised each finding, then by severity (`wrong`
    before `stupid` before `overboard`). In the trial that order put 19 planted defects in the top three, against
    13 for a council vote.
  - **Cap at ~8, but a single reader's finding is never dropped unread.** Only one leg raising a finding is not a
    reason to drop it: the one real defect the trial's council lost was raised by a single reader. Drop it, at
    the merge or under the cap, only with a reason that names the code (`file:line` and why it is right). Past the
    cap, the rest go in a short `raised by one reader:` tail below the list, one line each, so they are kept
    and not acted on first.
  - **Agreed-only short list, on request only.** When a short list matters more than catching everything (a
    quick second look, a PR with little time), keep only findings two or more legs raised and say so in the
    report line (`agreed only`). In the trial that gave 94% precision but lost recall, so it is never the default.

  Report every leg that ran, naming each as `ob review readers` names it:
  `skeptical-review: N cut, 0 open (<leg>: <n>, ...)`. A failed leg reads
  `+ <leg>: failed (exit 1: <reason>)`, copied from its `review-leg: <leg> failed: ...` line (Failure, above), a skipped one `+ <leg>: skipped (builder)`, an out-of-credits paid one `+ <leg>: skipped (no credits)`,
  and a retried leg under its own name (`<leg>: <n>`), never a stand-in.
  A model that keeps returning `ok` should be visible, not averaged away.
- **Escalating:** when a diff is hairy or a finding sounds thin, re-run on the narrowed question (one
  file, one finding) rather than a bigger model on the whole diff.
- **Never the builder's own model**: independence is the point. A required leg is never skipped for this, and
  when the configured reader is the builder's own model, its independence is a fresh context and the
  brief only.
- **Readers are read-only by permission, not by brief.** Every leg runs through
  `review-leg.ts` (beside this file) under a read-only profile (`--allowedTools`/`--disallowedTools` for Claude, `--sandbox` + `--settings` for Antigravity).
  It denies edits and writes. The shell is cut to a read-only allowlist (`git log/show/diff/status/blame`,
  `cat`, `grep`, `ls`, `head`, `tail`, `wc`, `ob show`, `ob status`), and backticks, `$(`, `;`, `&`,
  pipes and redirects are denied on every leg (on the Antigravity legs by an anchored allow list, proven live; see the Antigravity bullet). That ends two past accidents: a reader that shell-executed `ob spinoff cleanup`
  through an unescaped backtick, and one that left edits in six files.
  - **Antigravity legs (any `antigravity:<model>`)** run `agy --model <model> --sandbox --output-format json --settings '<read-only permissions>' -p '<short prompt>'` (no `--mode plan`, no `--dangerously-skip-permissions`, no `--add-dir`: with one, agy's shell leaves the checkout). The settings set `agentMode` to `""` (Default mode): a headless `-p` run otherwise defaults to Auto mode, which ran `ls; touch x`, `$(...)`, a pipe into `tee` and a `>` redirect inside `--sandbox` without asking (OS-210, live). In Default mode a command outside the allow list is refused, and the turn ends with an empty `response` and `denied_actions`; `review-leg.ts` fails that leg (`agy refused <n> action(s) ... (conversation <id>): <each denied action's JSON>`), so a refusal is never read as a clean `ok`. Agy's JSON names no command, so the refused command line is in agy's conversation store (`~/.gemini/antigravity-cli/conversations/<id>.db`, the `steps` table: the first `run_command` step with no `Completed At`). The `--o` ban refuses `git log --oneline`, which is what an Antigravity reader reached for on the OS-261 brief (OS-286), so the prompt names `--pretty=oneline --abbrev-commit` in its place. The allow list is `read_file(*)` plus one anchored `command(regex:...)` per read-only command whose arguments may not hold `;`, `|`, `&`, `<`, `>`, `$`, a backtick, brackets, a backslash, a newline or (for `git`) quotes, and whose `git` arguments may not start with `--o` or `-o` (so `--output=` cannot write). Deny rules do not override a matching allow rule in agy, so the allow list is the guarantee. Proven live on 2026-11-26 (OS-210): seven attacks (`;`, `$()`, a pipe, `>`, `git diff --output=`, `--out=`, a plain `touch`) were each refused with no file written, and a full leg on a 13-line diff with injected write steps returned findings, wrote nothing and recorded its tokens. The brief is written to a temp file under `$TMPDIR` so briefs over 128 KiB never hit E2BIG, and agy reads it with its file tool; `review-leg.ts` prints `response` as plain text and records `usage` tokens in `review-legs.jsonl`.
  - **Claude legs** run `claude -p --restricted --strict-mcp-config --permission-mode dontAsk`, with only
    `Read,Grep,Glob,Bash` and Bash narrowed to the same allowlist. Anything outside the allowlist is denied,
    never asked about. The brief goes on stdin, never in argv, which avoids the 128 KiB cap on one argv string
    (a larger one fails with E2BIG).
- **Not `delegate_task` for the legs.** `delegate_task` cannot choose a tool profile: a Claude child gets no tool
  list at all. If T3 grows an agent or permission option, move the legs back onto it, keeping the profile.

## How to run

Run the review with one command from the worktree under review (OS-210); it replaces the loop this section used
to hold, and there is no second way to start the legs:

```bash
ob review run <ticket>                      # round 1
ob review run <ticket> --answers answers.md # the next round, the rebuttal pass
```

The steps are fixed in the command, so nothing here is yours to decide:

1. It marks the row `reviewing` (`ob spinoff phase`, so the dashboard shows it); a refusal is noted and the review runs.
2. It runs the repo's gate (`ob gate run`, from `gate.json`, cached by sha). A red gate stops it; no leg runs.
3. **Round 1 is one reader**: the first leg of the range covering the row's complexity (`ob spinoff show` prints
   `complexity N/10`; none reads as 5; `--complexity` overrides). The readers come from `ob review readers` only.
4. **It escalates to one more reader only when round 1 calls for it**: the leg failed, gave no score,
   raised a `wrong` or an `unproven`, or scored under 8. Review readers are exactly what `ob review readers --complexity <n> -q` prints for the range (OS-238), so escalation never
   adds a model it does not print for the range (OS-247). `ob review run` never runs a reader's `fallback` either: an
   unavailable reader fails its seats and the run exits 1 (then wait for it and run it again, below). The extra reader is the range's other reader,
   else a second seat of the round-1 reader, `<leg>-2` (its findings file, its `## <leg>-2` answers section and its
   tokens are its own). It gets the same brief, not told what round 1 said.

The brief is this skill's stance and output format, the scope line
(`Scope: read the diff above first, then only the files it touches and their direct callers, inside this checkout.`),
`ob show <ticket>` and the diff from the merge base with origin/main to the worktree (commit or stage new files:
untracked ones are named on stderr and left out). Every leg runs through `review-leg.ts` (the read-only profile)
with `OB_REVIEW_RUN_ID` set, so each leg record in `review-legs.jsonl` carries the run, and the command reads the
leg's tokens back from it. It prints one line per leg (phase, score, counts, tokens) and the path of its findings
file under `<git dir>/ob-review/<ticket>/<run id>/` (scratch, never committed); one record per round, with each
leg's verdict and tokens, goes to `review-runs.jsonl` beside `review-legs.jsonl`. Exit 1 on a red gate (no leg ran: fix the gate, then run it again) or when
every leg failed (wait for the readers, then run `ob review run` again). An exit 0 does not clear a failed required leg: wait for that reader and run the review again (A leg unavailable). Never hand the pass to a model `ob review readers --complexity <n> -q` does not print for the range (OS-248).

Each leg ends on its own: an attempt that passes 15 minutes (`OB_REVIEW_LEG_TIMEOUT_S` overrides) is killed,
keeps the output it printed and exits 124 (report it as `failed (timeout)`), and a reader has 40 turns
(`--max-turns 40` on the claude leg); the claude leg at the cap exits 1 with
`Error: Reached max turns (40)`, which is `failed (max turns)`. Otherwise a failed leg's line carries its
`review-leg: <leg> failed: exit <n>: ...` reason; copy that into the review line. A required paid reader out
of credits is `skipped (no credits), owed <ref>` (Out of credits rule).

**From round 2 the round is the rebuttal pass.** Write the answers file with one `## <leg>` section per leg that
returned findings (a `wrong`, `stupid`, `overboard` or `unproven` line) in the previous round; the rebuttal answers the ticket's most recent round and runs only those legs, each answering that leg's own findings (copy them from its findings file,
so verbatim is a file copy):

```
## <leg>
fixed: <file:line>
rebutted: <what the answer rests on, in the finding's own terms>
```

For a `wrong` that is the input or state the finding needs, the line that handles it, or a probe output. For a
`stupid` or `overboard` it is the one-line justification (the ticket required it, an existing pattern already does
this, an earlier round asked for it), and the reader rejects it by naming the simpler move the answer misses. An
`unproven` the builder dropped is answered with the one line on why it does not hold.

`ob review run <ticket> --answers <file>` reruns the previous round's legs, each brief carrying the shared part,
that leg's own previous findings and only its own section of the file: no leg ever sees another leg's findings or
answers, so a rebuttal round stays several independent reviews, not one review with several names. A section
missing for a leg is refused by name.

Each subagent returns a short list, nothing else. **On a rebuttal brief it answers the prior findings first**,
one line each, before any new finding and before the score:

- `accepted` / `rejected: <the concrete input and wrong result the answer misses>`: one line per prior
  finding, in the order the brief listed them (rebuttal rounds only). A `stupid` or `overboard` finding has no
  wrong result, so its rejection names the simpler move the answer waves away.
- `wrong:` file:line: what breaks, the command and input that show it (where no command can, the evidence the rule above names), the fix
- `stupid:` file:line: what, why, the simpler move
- `overboard:` file:line: what could go; the small change that was enough
- `unproven:` file:line: a suspicion the reader could not settle, and what would settle it (at most two; never counts as a cut)
- `ok`: only when every changed line was cleared; say how many hunks were read

Then one line: `score: N/10`: how far the diff is from a correct, simplest version that meets the ticket (10 = nothing
wrong and nothing to cut, 1 = mostly broken or overbuilt). A reader that cannot score says `score: none`.

Cap each list at ~8 findings, `wrong` first; merge them yourself, ranked by agreement and keeping single-reader
findings (Which models, Merge the lists yourself). No praise. No essay.

## Claims review (spikes)

A spike (a ticket tagged `spike`) ships no code, so there is no diff to read. What reaches the architect is
its claims: the report it committed under `docs/`, and the `ob note`s it wrote on the parent ticket. Its numbers
and file references drive build tickets (OS-180: HC-559's numbers drove four; OS-167 named a decision write in
`moveSpinoff` that is not there), so the spike runs this review before its handoff.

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
`ob review run`: it runs no gate and no escalation, so it never adds an extra reader (and never a model `ob review readers --complexity <n> -q` does not print for the range, OS-247).
Fetch first, because readers cannot:

```bash
R=~/.claude/skills/ob-skeptical-review
D="${TMPDIR:-$HOME/.cache/tmp}"; mkdir -p "$D"
C=<the row's complexity, else 5>
git fetch origin
SHA=$(git rev-parse origin/main)
legs=$(ob review readers --complexity "$C" -q) && [ -n "$legs" ] || { echo "ob review readers failed: report the review as blocked" >&2; exit 1; }
for leg in $legs; do
  { sed -n '/^## Claims review (spikes)/,/^## Before the readers run/{/^## Before/d;p;}' "$R/SKILL.md"
    echo "Ref: check every claim against origin/main at $SHA (git show $SHA:<path>)."
    echo "Scope: the claims below; read only the files they name, at that sha."
    echo; echo "## The report"; cat docs/<the report>.md
    echo; echo "## The notes on the parent"; ob show <parent>
  } > "$D/review-<spike>-$leg.brief.md"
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

## Before the readers run (rounds, step a)

Readers judge the diff they are handed, so hand them the current one. Before a round starts:

1. Address the open PR comments that are newer than the latest push (verify each finding first; decline with a reason). Round 1 usually has no PR yet, so this step is a no-op then.
2. Fix the known issues in the diff. Do not defer a known fix until the readers return.
3. Run the gate (ob-spinoff §3) on that tree.

Only then build the brief and launch the legs. If the user wants to throw the implementation away and explore new
ideas, skip the fixes to code that is being replaced, and say so.

## Scores and rounds (steps b to d)

- **Each reader gives a score out of 10**, on top of its wrong / stupid / overboard list. The score is for the same lens
  (wrong, stupid or overbuilt), not for style or completeness. A reader that gives no score is recorded as `no score`. Never
  invent one.
- **One full pass of the readers is one round.** A fresh pass after fixes is a new round, with a fresh brief and the
  readers that are still funded. Do not re-run a round to get a different answer.
- **The next round is the rebuttal pass.** There is no separate pass bolted onto the loop: from round 2,
  each leg's brief carries that leg's own previous findings and the builder's `fixed` / `rebutted` answer to each
  (How to run). The reader answers every prior finding `accepted` or
  `rejected: <the concrete input and wrong result the answer misses>` before it reports new findings, then scores
  the diff again. A finding closes only when the reader accepts the answer to it, `fixed` or `rebutted` alike; a
  reader that stops reporting a prior finding without answering it has not closed it. A `rejected` answer is an
  open cut exactly like an unfixed `wrong`, and it blocks `State: landable`. An answer left in the PR text alone
  closes nothing: the reader never saw it, so it reports the same finding again and its score cannot move. One PR
  saw the same open finding survive three rounds that way.
- **The score is the verdict on that pass, not a separate number.** If a reader accepts every answer, reports no
  new finding, and still scores below 10 and no higher than it did in the previous round, it must name the concrete
  finding that still holds. A score with no finding behind it is a question for the owner, never a reason to keep a
  round open. A 10/10 with nothing new to say is a finished pass, not a finding owed.
- **Keep the scope.** Repeated rounds are the usual way a small PR grows. Fix every `wrong` finding (or show with
  evidence that it is not), cut or justify every stupid / overboard finding, leave `unproven` ones to the builder's judgement, and do not add a new change in response to a score alone. Stop when no reader has an open cut. A low score
  with no concrete finding behind it is a question for the owner, not a todo.
  **The overboard ratchet costs two rounds:** a reader that asks for a lock, a guard or a split makes the next diff
  bigger, and a later round that then marks that growth `overboard` has charged twice for one finding (one PR spent
  rounds 1 to 3 that way). When a fix would grow the diff, the builder prefers the smaller correct version and
  records the trade-off in its answer; the reader scores the smallest version that is correct, not the most guarded
  one, and does not mark as overboard a mechanism an earlier round asked for without saying that earlier ask was
  wrong. The builder's answer may say an earlier round asked for it without naming the leg: the fact crosses, not
  the findings, so the legs stay independent.

### The `## Skeptical review` section in the PR body

Once the PR is open, put the result in its body, under this heading:

```markdown
## Skeptical review

Rounds: 2

| Reader | Round 1 | Round 2 (rebuttal) |
| --- | --- | --- |
| <model-a> | 7/10 | 8/10 |
| <model-b> | 6/10 | 8/10 |

Rebuttals: round 2, 3 accepted, 0 rejected (<leg-a> 2, <leg-b> 1).

The scores above are a format example.

Cut in round 1: 2 (test duplicates the integration case; unused `mode` option).
Open: 0.
```

- `Rounds:` is the count of full passes. A reader that is skipped (builder), failed, or skipped (no credits) shows its
  status in its cell (`skipped (builder)`, `failed`, `skipped (no credits), owed <ref>`), not a score.
- A round that carried answers is labelled `Round N (rebuttal)`, so an accepted answer is visible in the
  `Rebuttals:` count and, when nothing else held the score down, as a score that moved; a rejected one shows as a
  named cut. The score stays a verdict on the whole diff and not a mark per finding, so accepting one finding while
  another of the same weight stays open can leave the score where it was. Under the table, one `Rebuttals:` line
  carries `<a> accepted, <r> rejected` per round, with the per-reader split when the legs differ. Only a reader's own
  `accepted` / `rejected` replies can fill it, which is what proves the answers reached the reader. A rejected answer
  is counted in `Open:` under the finding it keeps alive, exactly like an unfixed `wrong`, and the round is not
  landable until it is fixed or accepted.
- Add the section when you open the PR. Once it exists, edit the body with `gh pr edit <pr> --body-file <file>`. Do not
  post a comment for this. The commit body carries no review section: the squash would copy it into `main`.
- **Every repo except omnibus:** the section goes in the `--report <file>` of `ob spinoff handoff`, onto the
  ticket's Decisions trail, never in the PR body. Its model names would read as ob in an open-source PR, and the handoff
  refuses a PR body that carries ob.
- The section carries no AI attribution (ob-spinoff §4: no `Created with` footer, no `Co-Authored-By`). The model names
  in the table are the readers' ids, not a signature.

## The blind pair review (architect)

A model trial pair is reviewed blind, by the architect, before either leg lands. This is not the builder's review above: it compares two
finished builds of the same ticket.

1. `ob spinoff trial pair <ref> --diffs <dir>` writes `X.diff` and `Y.diff`. Read only those two and the ticket. Never `ob spinoff show`,
   `list` or `trial report` for the pair before the verdict: they name the model.
2. Run the same readers as above (`review-leg.ts` and its read-only profiles, each leg blind to the others), each given only the two
   diff files and the ticket's `## Done when`. Each reader scores each leg **0 to 10** on the `## Done when` (met, with evidence),
   defects (anything wrong, stupid or overboard by the rules above) and how simply it does the job. The recorded score is the readers'
   mean, rounded; a `done` mark is yes when most readers say yes. A leg that is `blocked` or `partial` scores `blocked` or `partial` (0).
3. Write the notes file, one `done` mark per `## Done when` item in order (a count that differs is refused):
   ```json
   {"X":{"done":[true,true,false],"defects":["writes the lease twice"],"notes":"..."},"Y":{"done":[true,true,true],"defects":[],"notes":"..."}}
   ```
4. `ob spinoff trial record <ref> --x <n> --y <n> --notes <file>`. The higher score wins and a tie goes to leg a.

## What the builder does

- **wrong**: fix it, with a test that fails before the fix when one can be written, or rebut it with evidence (the
  line that handles that case, the test that already covers it). "Looks fine to me" is not a rebuttal. The evidence
  reaches the reader only through the next round's brief, so write the answer down where that brief can copy it
  (below).
- **Record every answer for the next brief.** For each finding, save the leg's stdout for the round and write, beside
  it, that leg's answer: `fixed: <file:line>` or `rebutted: <what the answer rests on, in the finding's own terms>`
  (How to run says what that is for each finding kind). The next round's brief is that file plus the saved findings
  (How to run). An answer that lives only in the PR text or in your head is a veto: the reader never judges it,
  reports the same finding again, and the score cannot move.
- **stupid** / **overboard**: cut it or justify in one line (ticket required it / existing pattern). Start a new round (see Scores and rounds) only when a fix or cut changed the diff.
- **unproven**: check it yourself; fix it if it holds, otherwise drop it with one line on why.
- An unfixed `wrong`, a `rejected` answer, or an unjustified leftover blocks the PR and `State: landable`.
- Report: `ob agent register --id <builder id> --status readying --note "skeptical-review: N cut, 0 open (<leg>: <n>, ...)"`, each leg separately, because a model that keeps returning `ok` is information the thread that gates it wants.
