---
name: ob-babysit-pr
description: Monitor a pull request and route checks and review events to its owner. The team sentinel owns Dependabot and handed-off builds. The architect owns its chart and docs(skill) PRs and spike report PRs.
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# Babysit PR

Adapted from [t3dotgg/tstack](https://github.com/t3dotgg/tstack) `babysit-pr` (see `skills/README.md`).
OmniSlash runs no review bots. Its PR checks are `gate` (`.github/workflows/ci.yml`) and, in a repo that has one, `ui-review`
(UISlash rules, plus an advisory model review, on PRs that touch the dashboard source). The watch tells the responsible role when a PR needs attention.

## Who watches

Before starting a watch or acting on a notification, verify the repository, PR author and handoff state. If ownership is unclear, resolve it before acting. Keep one watcher per PR.

- **Dependabot.** The repository team's sentinel owns discovery, watches, checks, conflicts, merge and rollout, including replacement PRs. Follow the Dependabot section of `ob-architect`. A watchdog alert, green check or related ticket never transfers the PR. If another role receives the event, check for existing coverage, relay missing information once with `ob send <team> sentinel` including the URL and holds, then stop any duplicate watch that role owns. The architect may dispatch a separate prerequisite ticket.
- **Standard builds.** The builder waits for CI before handoff under `ob-land` step 4a, then stops. The sentinel takes the watch at handoff. Builders never merge.
- **Architect.** Watch only your own chart and `docs(skill)` PRs and spike report PRs under `ob-land`. Preserve owner approval of the current spike report before merging.
- **Child tasks never watch.** A delegated review does not transfer ownership.

Use the harness's required watch mechanism. Where `pr-wait` applies, the responsible role starts it in the background and ends the turn. Its exit wakes that role. The builder's foreground CI wait uses `pr-wait --until green` where supported. Check builder row readiness with `ob spinoff gateable`.

## What counts as ready

A PR is ready to gate when **the `gate` check and every other check on the PR head are green and the PR is mergeable** (`CLEAN`,
`HAS_HOOKS`, `BEHIND` or `UNSTABLE` with `MERGEABLE`). A pending PixelSlash review is not a check that has to finish (below). `gate` is the CI gate for typecheck and test (the comment at the top of `ci.yml`), so a
green `gate` wakes the responsible role. Before the merge that role reads that check on the head SHA (ob-land step 4b) and verifies local evidence for that SHA and inputs, running only outstanding checks (step 3): typecheck and test are not re-run. Do not invent a green.

## PixelSlash is a review, not CI

This is the one rule every check wait follows; the other skills point here.

- **A PixelSlash status** is one whose name is `PixelSlash` or starts with it (`PixelSlash / hackcove-ui-actions`). It
  waits on a human review in PixelSlash, not on a runner, so a pending one never completes on its own.
- **Pending: not waited on, and not a failure.** It is reported on its own line, `PixelSlash review owed: <status> <link>`,
  so the assigned reviewer sees the outstanding review. The handoff goes through with that line in its report and on the trail.
- **Failed or errored: it still blocks.** That is a broken upload, not a review (file it as a PixelSlash failure, `ob-spinoff` §3).
- **Never `gh pr checks <N> --watch`, and never "wait for all checks":** both wait on a pending PixelSlash review for ever.
  Wait with `pr-wait <N> --until green` (below), which applies this rule. `ob spinoff handoff` applies it too
  (`isPixelSlashCheck` in `platform/cli-coord/src/commands/handoff-ci.ts`).

## Routing a wake

A wake is news, not a merge decision. Recheck ownership above and the current head. For Dependabot, use the repository's required checks and the Dependabot procedure in `ob-architect` instead of the table below. A red check leaves the PR open with a ticket. No builder handoff is required.

For other PRs apply the table with the exceptions in `ob-land` for charts, skill changes and spike reports.

| Wake | Action |
| --- | --- |
| `gate` check green on the head SHA, PR mergeable | Verify local and visual evidence once and run only checks owed under ob-land step 3. After a conflict rewrite the gating seat owns fresh checks. If they pass, the verdict is `landable`, and either the row is `handed-off` or the PR is the architect's own, merge with ob-land step 4b. |
| `PixelSlash review owed: ...` lines on a green wake | Follow the visual review assignment in the repo's `AGENTS.md` "Visual check" section. Require clearance before merging. |
| `gate` (or another check) failed | For a handed-off build, send the failing check and its link to the builder. The builder fixes it on the branch, re-gates, pushes and hands off again. |
| `DIRTY` or `CONFLICTING` | Verify the conflict against the fetched PR target and follow `ob-land` step 3. |
| `BEHIND` | Advisory. Verify mergeability and branch protection. Diagnose any policy block without rewriting the head. |
| A comment or review from someone else (printed, but it does not end `--until ready`) | Read it. Act only on comments newer than the latest push. Verify a finding against the source before you change code. |
| Merged or closed | Stop. A merge runs ob-land step 5 (deploy and close); a close without merge is the owner's call. |

Keep the PR at the size the goal needs. Decline a finding that widens scope with a written reason
(`ob-leaving-pr-comments`), and list it as a follow-up.

## Waiting: `pr-wait`

Wait with `scripts/pr-wait` from this skill's directory (use its absolute path), in any harness:

```bash
pr-wait <pr> [--repo owner/name] [--until ready|green|any-change] [--gate gate]
```

It prints one line per real event and exits: `0` when the `--until` condition is met or the PR merged, `1` when it
needs action (a check failed, a failed PixelSlash status included, conflicts, closed); `green` and `ready` print a `PixelSlash review owed:` line for each pending PixelSlash status before the last line, `2` on bad input or when another `pr-wait` already watches
the PR. Run it as a background command (Claude: Bash `run_in_background`, which re-invokes the thread when it exits), with its output teed to a log under `~/.cache/task-logs/`; it ends on its own. Run it exactly like this, with
`pipefail`, so its exit code survives the `tee` (without it the pipeline exits 0 whatever `pr-wait` returned, and a
`cannot read` exit 2 from a wrong `--repo` wakes the thread as if the PR were ready):

```bash
mkdir -p ~/.cache/task-logs; set -o pipefail; ~/.claude/skills/ob-babysit-pr/scripts/pr-wait <pr> --repo <owner/name> --until ready 2>&1 | tee ~/.cache/task-logs/<project>-pr-<pr>-$(date -u +%Y%m%dT%H%M%SZ).log
```

Read the exit code when it wakes you, not only the last line. Start it again after a push or a resume;
it remembers what it already reported. A second `pr-wait` on the same PR exits at once. Do not start a second one.
On start it moves the building spinoff row whose branch and repo are the PR head to phase `pr_ci` (OS-285). A handed-off row is
left alone, so the sentinel's watch changes nothing, and so is a sent-back row in `updating_pr`.

**Only the responsible role runs it as a watch.** The one builder use is the CI wait before its handoff: `pr-wait <N> --until green` in the foreground, with no `tee` and no background run (`ob-spinoff` §3).

## Stop the wait when you stop

When the responsible role hands a gate back or stops watching a PR for another reason, it stops that PR's background
`pr-wait`. A merge or close ends it on its own.

- **A `pr-wait` that cannot read the PR** has a wrong `--repo` or number, or GitHub's GraphQL rate limit is used up. Check
  `gh api rate_limit --jq .resources.graphql`. If `remaining` is near 0, wait for `reset` once, then watch again.
  Never watch again in a tight loop.
- `gh pr create`, `gh pr view` and `gh pr checks` use GraphQL. `gh api repos/<owner>/<repo>/pulls/<n>` and
  `gh api repos/<owner>/<repo>/commits/<sha>/check-runs` use REST, which has its own limit.

## Stay quiet

When an event needs no action, end the turn without a message. Never post or say "still waiting". Never write a
watcher, polling loop or `sleep` loop of your own.
