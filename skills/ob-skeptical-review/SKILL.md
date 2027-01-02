---
name: ob-skeptical-review
description: "Adversarial pass on a builder's diff. The readers presume every changed line is wrong (buggy, stupid or overbuilt) and clear a line only when they can show it is right. Triggers: skeptical review, adversarial review, council, overkill, overboard, YAGNI on this diff, spinoff self-review. Check the finished work against the ticket, including omissions."
---

**Reviewer · evidence** · Follow [team and communication rules](../ob-cli/team.md).

# Skeptical review

For scheduled jobs, timers and watchers include the [unattended job contract](../ob-spinoff/unattended-jobs.md) in the review.

Review the worktree against the merge base of HEAD and the checked target SHA.

## The stance: every line is wrong until shown right

**Start with the Done when items.** For each item, find the code path and its proof in the diff and the relevant worktree commit messages (`git log`). Apply the line-by-line stance to each path as you trace it, and try an input or state that breaks the rule. Check the stated goal and exclusions for missing behaviour. After that, read the other lines and apply any additional checks for the kind of change. For evidence outside the allowed scope, name the outstanding check and what would settle it. Never infer a test run or a visual match from code.

The reader starts from the presumption that **every added or changed line in the diff is wrong**, and the builder has
to be proven right, not the other way round. Go through the diff line by line, hunk by hunk. For each line, try to break
it: what input, state, caller, race, error path or platform makes it do the wrong thing? Is it needed at all? Is it in
the right place? A line is cleared only when you can say, in your head, why it is correct, needed and in the right
place. Do not skim a hunk because it looks routine; routine lines are where the bugs the builder stopped looking at sit.
Read the surrounding code and the callers a line depends on before clearing it.

Look at the change as a whole and ask **Is this as simple as it can be?** If a simpler approach would meet the same requirements and preserve the safeguards, point to the lines it would replace and explain how.

Findings come in three kinds:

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

**Report only what has a practical effect.** Name who gets a wrong result, which safeguard is ineffective, or which code can go and what that saves. Apply the mandatory checks below with their stated evidence. Leave out remarks about the wording of a comment, small duplicates and taste.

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
- **A misleading comment** (wrong). Report a false claim about behaviour or a constraint when following it would lead to a concrete error the comment checker cannot detect.
- **What the linter cannot see** (stupid). New exports that nothing imports, and a catch that swallows
  the error (holds only a comment, or logs and carries on where the caller needed to know).

## Which models

Check `ob review readers --complexity <n> -q` for the row's complexity as recorded on the row. For a legacy missing score check the live CLI default rather than guessing. The first reader is required, even for the builder's model: use a fresh independent context. Skip a secondary reader that uses the builder's model as `skipped (builder)`. Never substitute a fallback, unlisted model, manual pass or delegate. Use the read-only driver. For spikes skip build rounds and follow Claims review below. For trial pairs follow the blind procedure below. Before provider diagnostics, setup or authorized standalone runs read [reader configuration](reader-configuration.md) and [sandbox requirements](sandbox.md). Standalone legs require `OB_REVIEW_NO_FALLBACK=1`.

**Merge the lists yourself.** Keep readers blind. Combine duplicates with reader IDs. Rank by agreement then severity. Keep about eight leading findings and list remaining single-reader findings separately. Never drop one without evidence at file:line. Only on explicit request filter the summary to findings with at least two readers and label it `agreed only`. Resolve all findings regardless. Narrow difficult follow-ups to the disputed question.

## How to run

Before each round address newer PR comments, justify declines, fix known issues and run only the pre-review checks in `ob-spinoff` §3 on the current tree. Never start another acceptance procedure from this step. Stage or commit new files. The driver excludes untracked files. Set `checked_target_sha` to the verified target SHA. Keep it for the review and retries. After a conflict rebase recheck the target and begin a fresh review.

```bash
OB_REVIEW_DIFF_BASE="${checked_target_sha:?}" ob review run <ticket>                      # round 1
OB_REVIEW_DIFF_BASE="${checked_target_sha:?}" ob review run <ticket> --answers answers.md # the next round, the rebuttal pass
```

Run the first command for round 1 and the second for each rebuttal. Wait on the process until completion or heartbeat, then resume the same wait. Handle failure notifications promptly. The driver probes readers and checks the gate before review. Fix a red gate first. Round 1 adds one independent reader for failure, missing score, `wrong`, `unproven` or score under 8. A second seat of the same reader uses its own `<leg>-2` ID, findings and answers.

Read every leg's output, including on exit 0. Use the printed findings paths under `<git dir>/ob-review/<ticket>/<run id>/`. Keep per-leg output and answers out of git. Copy the driver’s exact exit and reason. Report exit 124 as failed (timeout) and an explicit turn cap as failed (max turns). Except for the explicit credit rule below, required failure or all readers failing blocks: report it, wait and rerun when available. Never skip review or use `needs-human` for an unavailable reader. Secondary failure alone does not block.

- **Out of credits rule.** Before classifying a quota or credit failure, read [credit handling](credits.md). Only the driver's explicit exhausted-credit marker qualifies. Record required paid review debt and its ticket. Optional skips incur no debt. Never substitute a fallback. Use `OB_REVIEW_NO_FALLBACK=1` on any authorized standalone leg.

From round 2 supply one section per previous reader with findings, answering every finding in order. Each reader sees only its own findings and answers alongside the common brief and current diff.

```
## <leg>
fixed: <file:line>
rebutted: <what the answer rests on, in the finding's own terms>
```

Fix `wrong` with a regression test where possible or show the handling line, input or probe. Cut or justify `stupid` and `overboard` with requirements, precedent or an earlier request without identifying another reader. Verify `unproven` yourself and explain any dismissal. Prefer the smallest correct fix and record trade-offs. A reader must explicitly accept each fix or rebuttal in the next round. A PR reply alone closes nothing. Rejection, silence or an unjustified leftover blocks landing. Never repeat a round to improve a score. Ask the lead about unsupported scores rather than expanding scope.

Each subagent returns a short list, nothing else. **On a rebuttal brief it answers the prior findings first**,
one line each, before any new finding and before the score:

- `accepted` / `rejected: <the concrete input and wrong result the answer misses>`: one line per prior
  finding, in the order the brief listed them (rebuttal rounds only). A `stupid` or `overboard` finding has no
  wrong result, so its rejection names the simpler move the answer waves away.
- `wrong:` file:line: what breaks, the command and input that show it (where no command can, the evidence the rule above names), the fix
- `stupid:` file:line: what, why, the simpler move
- `overboard:` file:line: what could go; the small change that was enough
- `unproven:` file:line: a suspicion the reader could not settle, and what would settle it (at most two; never counts as a cut)
- `criterion <item number> | supported / contradicted / unchecked | <path:line and why, or missing proof>` for every Done when item in order, including on rebuttal. These lines are outside the finding cap. Pair each contradiction with a separate evidenced `wrong:` finding, even beyond the usual cap. Use unchecked for missing proof alone.
- `ok`: only when every changed line was cleared and no criterion is contradicted. Say how many hunks were read. This does not clear unchecked evidence.

Then one line: `score: N/10`: how far the diff is from a correct, simplest version that meets the ticket (10 = nothing
wrong and nothing to cut, 1 = mostly broken or overbuilt). A reader that cannot score says `score: none`.

Cap each list at ~8 findings, `wrong` first; merge them yourself, ranked by agreement and keeping single-reader
findings (Which models, Merge the lists yourself). No praise. No essay.

## Claims review (spikes)

For each spike’s report and its own parent notes, read [claims review](claims.md) beside this skill before starting readers. Use the configured claims legs and rebuttal rounds there. Skip the build driver and escalation. Handoff requires zero open findings and the final tally with every leg.

## Record the build review

Update `## Skeptical review` in the same private handoff report each round. Only on private omnibus, also include the section when opening the PR and refresh it after later rounds via `gh pr edit <pr> --body-file <file>`. No attribution. Include:

- `Rounds: <count>` and a table with reader IDs and a column per round. Label answer rounds `Round N (rebuttal)`. Use actual scores out of 10, `no score`, skip status or failure with reason. Include owed refs for required paid skips.
- `Rebuttals:` accepted and rejected totals per round from explicit replies, split by reader when different. Name cuts and reasons per round. Count rejected and unresolved findings in `Open:`.
- Register `ob agent register --id <builder-id> --status readying --note "skeptical-review: N cut, 0 open (<leg>: <n>, ...)"` only with actual counts. Keep a separate entry for each reader and never invent a score. Include each reader, even zero, and append skips or failures as `+ <leg>: <status and reason>`. Never claim zero while findings remain.

## The blind pair review (architect)

For a model trial pair, the architect must follow [blind pair review](blind.md) beside this skill before either leg lands.
