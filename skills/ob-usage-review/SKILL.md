---
name: ob-usage-review
description: The daily Claude token review. Reads `ob usage day --compare`, names at most three levers that would cut the most dollars, asks the lead about each, and turns each adopted lever into a verified Models profile change, a rule or a ticket the same day. Use when the lead asks what they can do better with their tokens, why usage is high, for the token or usage review, or when a scheduled daily review fires.
---

Follow [team and communication rules](../ob-cli/team.md).

# ob-usage-review

The point: find out every day what could be done better with the tokens, so the lead can refine how they work and get more done with the same tokens.

The review itself must be cheap. Run it in the current morning planning thread when called there, otherwise in a fresh thread, start no subagents, and never read a whole transcript: the report is the evidence.

**Projects are the ones in `ob project list`, nothing else** (`skills/ob-architect`). The report's project lines are already only those; everything outside their checkouts is the one `not an ob project` line. Never name a lever after a directory, a scratch thread or a repo that is not an `ob` project: a lever on that line is about the line as a whole.

## Steps

1. **Read the numbers.** `ob usage day --compare` (last 24 hours against the 24 before). Note the total, the weekly window line (points ahead or behind pace), and the biggest rows in each section.
1b. **Read CodeBurn as a second source.** From `$TMPDIR`, run `npx -y codeburn optimize --period week`. It reads the session files on disk and only reads them: never `optimize --apply`, and no CodeBurn plugin, hooks, MCP server, menubar or desktop app. Take from it what `ob usage day` does not show: the optimize findings with a measured dollar figure (one-hour cache writes never read, context-heavy sessions, high-cost outliers, the long-context price line). An `estimated` finding is a lead, not a lever. Its `.cache` read ban does not apply when `$TMPDIR` is under `~/.cache`: the scratch is there on purpose. Its prices differ from `ob usage day`'s (another window, other rates), so compare like with like and name the source of every figure: a CodeBurn figure's share is of the week's total in `optimize`'s header, never of the day's.
2. **Read the last levers.** Read previous focus items for decisions and outstanding proposals too. Separate pending changes from applied changes with measured results. Do not re-propose pending work. The levers log in your main repo (for example `docs/usage-levers.md`): what was adopted on which day, and the numbers it was meant to move. If a lever's figure did not move in the `--compare` deltas, say so; it is a candidate to drop or redo.
3. **Name at most three levers**, largest dollar size first. Each one is:
   - the figure it moves, with its dollars and its share of the day from today's report (`cache read $516, 65%`); state the saving as a share of the day's usage too, not only dollars, and say it is the total across threads, not per ticket,
   - the cause read off the report (a session whose peak context sits at 360k, one thread doing most of the cost, subagents above 15%, a costly route with measured evidence for a cheaper alternative),
   - one concrete change: a rule (an auto compaction size, a proposed Models profile adjustment), a polling or watchdog loop to cut or slow, a role thread to retire, a skill to make shorter.
   A lever with no dollar figure behind it is not a lever. Skip anything under 5% of the day.
4. **Ask the lead about each lever** through [the question procedure](../ob-ask-one-by-one/SKILL.md), one question per lever: adopt, change, or skip. Put your recommendation first.
5. **Make each adopted lever real the same day.** During morning planning, record a ticket for each adopted change, including rules and Models edits. Include the exact proposed settings, any approval and the verification required below. Only the assigned implementer applies and verifies a change later. Mark it proposed until verified. Log decisions on the focus item instead of writing a PR or a separate log from planning. In a standalone review follow these rules:
   - For an approved Models configuration change, confirm the exact profile and intended edit. Save the prior effective settings, use the Models page or the matching `ob models` command and verify the resulting ranges, models and effort with `ob models show --json` on the launch machine. Also check `ob review readers --json` for reader edits. Report local overrides or mismatches. Log the before and after settings and verification in step 6. Leave scores and unrelated routes unchanged.
   - A rule for agents goes into the skill or `CLAUDE.md` that the affected thread reads, on a branch and its PR (`docs(skill): …`).
   - Code (a loop in `ob`, a change to how the CLI resolves routes) becomes a ticket: `ob add "<title>" --project <project> --body "<lever, figure, dollars>"`, on the project whose code it changes (OmniSlash's own for a change to `ob`).
6. **Log it.** For a standalone review append one entry per lever (adopted or skipped) to the levers log, in the same PR when there is one:

   ```
   ## 2026-11-18: <lever in a few words>
   - Figure: cache read $516 (65%) of $797; weekly 24% used at 10% of the week
   - Change: <rule, verified profile change or ticket ref>, or skipped: <why>
   - Check: <which line of `ob usage day` should move, and which way>
   ```

7. **Close short.** One line per lever (adopted, ticket or PR, or skipped) and the total. No tables of every figure: the report has them.

## The breakdown (when the lead asks for one)

When the lead asks where the tokens went, or for a breakdown, answer with these tables, each a markdown table, then three or four lines of what stands out:

1. **By role:** builders, architects, personal one-off threads, other (cost, share, sessions).
2. **Architects by team** (`ob t3 team list`): cost, sessions, peak context range.
3. **Builders by project key:** cost, sessions, the biggest tickets with cost and peak context.
4. **Personal one-off threads:** each by what it was (its opening prompt), cost, peak context.
5. **Context bands:** under 100k, 100k to 200k, 200k to 300k, 300k and over: share of calls, of cache reads, of cache writes; then the dollars past 200k.
6. **Thread starts:** cache writes under 100k in dollars, and the cost per start.
7. The weekly line on weekdays only.

Until `ob usage day` prints these itself, build them from `ob usage day --since <s> --until <u> --json` (`.sessions[]`: session, name, cost, calls, peakContext) with jq and awk in `$TMPDIR`, never reading a transcript into context. A session is an architect only when its file names its team (`architect of team`, `ob t3 architect <team>`, a start brief opening `Brief for <team> architect`, or the retired team-restart seed in transcripts from before role runs). A name or opening prompt starting `<KEY>-<n> ·` is a builder of that project. Sentinel, muse and scheduled runs are other. The rest are one-off threads, named by `rg` of the first user message cut to 150 characters. Do not trust an `architect-<project>` label in the report: it can hold builders and one-off threads. The bands come from the `.message.usage` lines of the window's transcripts, summed by `jq` and `awk` with duplicates removed by message id.

## Reading the report

| Line | Usually means | Typical lever |
|---|---|---|
| cache read is most of the cost | long contexts re-read on every call | a lower auto compaction size; shorter skill loads |
| cache write is high | contexts rebuilt often (new threads, cache expiry) | fewer short-lived threads; avoid idle gaps longer than the cache life |
| one architect session leads | the planning thread rides a big context all day | check auto compaction is on at 200k (`autoCompactWindow`), and move side work out of the planning thread |
| subagents above 15% | review legs or explorers fanned out | fewer legs, or a cheaper model for them |
| a costly model on most calls | compare actual launches with the active builder and review ranges in `ob models show --json` | propose a profile change to the lead without changing difficulty scores |
| a session named by its slug | a thread `ob` cannot map (scratch, another tool) | find out what it was before calling it waste |
| `not an ob project` is large | scratch threads and repos outside `ob project list` | ask the lead whether the repo should become an `ob` project (only the lead adds one), or move that work into a project |

Prices are estimates fitted to recorded costs (within about 20%); compare days with each other, not with a bill.
