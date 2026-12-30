## Bot pull requests merge themselves on green

A bot PR auto-merges on green.

- **What counts as a bot PR.** A pull request a scheduled or triggered workflow opens to refresh generated output: regenerated screenshots, their metadata, a pin file that names another repo's commit. It never changes code, tests, config or a workflow. A PR that does is not a bot PR, and it is gated and merged like any other (by the team's sentinel).
- **The bot gates and merges it itself.** A PR opened and merged with the workflow's own `GITHUB_TOKEN` starts no CI run and no push-triggered deploy, so the bot runs the repo's full gate in its own job, merges only on green, and starts any deploy with `gh workflow run`. A red gate leaves the PR open and fails the job.
- **The architect's part** is the ticket that builds the bot, its live proof, and any repo setting it needs ("Allow GitHub Actions to create and approve pull requests"). After that the architect does not gate each bot PR. A failing bot job is a ticket like any other failure.
- **It does not loosen anything else.** A builder still never merges its own PR, and nobody pushes to `main`.

## Dependabot pull requests are the sentinel thread's

The gating thread is responsible for Dependabot merges in every repo of its team. It follows handoff routing, so it moves with teams.

- **Who.** The thread a builder's handoff goes to also gates and merges the Dependabot PRs of every repo it covers: the team's sentinel (`sentinel-<team>`), which ob starts when the team has none. Nobody else merges them, and a thread that finds one outside its team's repos hands it to the team whose repo it is.
- **Gate.** The repo's required check (the actual PR target’s branch protection, else the check its `AGENTS.md` names) is green on the PR head SHA. A run under an old job name does not count. Investigate missing required checks on the same SHA.
- **Merge.** `gh pr merge <n> --match-head-commit <verified-sha> --squash --delete-branch --subject "build(deps): <what> (#<n>)"`, then verify the squash and CI on the actual target. Apply `ob-land` step 5 and deploy only from the deployment branch.
- **Conflicts.** The gating thread resolves Dependabot conflicts itself: rebase onto the checked target only on a proven conflict, resolve the conflicts ([conflict resolution](../ob-land/conflicts.md)), push, and re-gate the new head; for a lockfile, regenerate it with the repo's install rather than hand-merging it. Dependabot stops rebasing a branch someone else pushed to, which does not matter since it merges next. No `@dependabot rebase` comment is needed.
- **A major bump** gets its changelog read for breaking changes on top of the green gate. A red gate leaves the PR open with a ticket on that repo's tracker.

## Builder opens the PR; the sentinel gates and merges

The team's sentinel does the gating, merging and deploying, and "you" in this section is whoever gates. The architect does it only for the chart and `docs(skill)` PRs it opens itself, and for a spike's report PR.

For builds, the builder checks mergeability, records its verdict (a `State:` line on omnibus, `ob spinoff state` on the row everywhere else), pushes, opens its PR, hands off with the PR URL and **stops**: it never runs
`gh pr merge`, `ob deploy run` or `ob close` (a builder once merged its own PR and skipped the visual gate).
CI runs typecheck and test on every PR (`gate`), and there is no branch protection, so
**before you merge you read that `gate` check on the PR head SHA** (ob-land step 4b) and **verify recorded local and visual passes for this SHA and inputs, running only what is owed**. For a spike report conflict, follow the send-back procedure in `ob-land` before any rewrite. For other PRs the gating seat owns fresh checks after a conflict rewrite. Applicable checks include `moon run <app>:build` for an app, `moon run cli-db:test` twice (the second `--force`) for db changes, the docs, the migration fingerprint read, the verdict,
the land guard, and any visual gate the repo requires. You do not re-run typecheck or test locally when that check is
green. The same holds in every repo: a check that passed on the current PR head is not re-run locally, what that repo's CI does not run stays a local job, and CI that is red, missing, on an older SHA or absent keeps the local gate. For spike reports use only the spike procedure in `ob-land`. For builds read the verdict and the PR; a PR whose `gate` is red goes back to its builder; follow `ob-land` step 3 and rebase onto the checked target only on a proven conflict, resolve the conflicts ([conflict resolution](../ob-land/conflicts.md)), push, and re-gate the new head. You merge
through `ob-land`'s gating-seat steps (2, 3, 4b, 5: `gh pr merge --match-head-commit <verified-sha> --squash --delete-branch`, then apply step 5’s deployment branch and closure rule). The deploy belongs to whoever gated and merged: a team's sentinel runs it too, plus any deploy the repo's `AGENTS.md` names. Publishing a package release stays where the repo's rules put it.
A builder's "green" is evidence; the merged PR plus `ob deploy status` is the record.

For a confirmed GitHub outage, follow the proven-main exception and local gate in `ob-land`.

Do not open a sentinel thread by hand unless the lead asks; ob starts the team's sentinel run itself when a handoff needs one.

### PR watch (architect-owned)

The architect watches only the PRs it gates or opens itself, and routes each wake per **ob-babysit-pr**, which holds the rules.

In T3 route independent ready steps first, leaving background work in flight. Store merge steps under Your own PR for chart and skill PRs and for accepted spike reports only. Watching an unaccepted report grants no merge authority. Store its merge step only after the lead accepts the current answer. Ensure each has its own native watch, reusing existing watches. When several need new watches, register them together as the final action and end the turn. Recheck each PR on wake. Elsewhere follow the supported wait in `ob-babysit-pr`. Never leave a PR to the watchdog. On a missed event handle the current state, route sentinel work with `ob send` and report the wake failure. A spike still requires acceptance of the current answer.

## Review + land (gate before merge)

The team's **sentinel** merges (the architect only for its own chart and `docs(skill)` PRs, and a spike's report PR): the builder opens the PR and hands off with its URL (`ob spinoff handoff` / `/ob-spinoff-handoff`), then stops.
For ordinary builds require a `handed-off` row and either `landable` or verified lead approval of this exact `needs-human` revision. Only [Sentinel recovery](../ob-land/holds.md) can supply a missing handoff on explicit direction from the lead for an inactive Builder with both holds absent and no work in flight. The Sentinel then **loads `ob-land` and follows its gating steps** (hold, read CI's `gate` on the PR head SHA, verify local and visual evidence and run only outstanding checks,
wait for the UI review on a dashboard PR, `gh pr merge --match-head-commit <verified-sha> --squash --delete-branch`, apply step 5’s deployment branch and closure rule). For an accepted spike report PR, follow the spike procedure in `ob-land` without a build verdict. Use the chart and skill procedures there for your own PRs. Only builds require a verdict. A `needs-human` build waits for the lead's handoff. A build with `blocked`, `partial` or a missing verdict cannot land.
- **Every repo except private omnibus:** the PR carries nothing of ob. The branch is a title slug (on OmniSlash, the lowercase ref), the verdict is on the
  row (`ob spinoff state`, printed by `gateable` / `show`), and the Done check and review are on the ticket's Decisions
  trail (`ob show <ticket>`). Squash with `--subject '<type>(<area>): <title> (#<pr>)' --body-file <plain body>` after the
  land guard passes on that subject and body. A brief for such a repo never asks for a ref in a subject or a `State:` line in git.
- **Follow the repo's landing convention.** In your main repo every change lands through a PR: impl
  on the builder's BRANCH, then a `landable` verdict, then the builder's PR, which the sentinel gates and squash-merges with the verified SHA pinned under `ob-land` step 4b.
  Follow step 5’s deployment branch and closure rule. Nobody pushes to `main`. In your main repo the **architect checkout is `main`**. Charts/decisions
  land via a short-lived `chart/…` branch and its own PR, which you open and merge: never commit to `main` directly. Read the
  repo's CLAUDE.md for which; never commit implementation straight to `main`. **Stage new files
  explicitly: never `git commit -am`** (drops new files).

## Cleanup (human runs it)

Merged tickets leave worktrees + branches behind. The human runs the repo's cleanup (your main repo: the `ob` cleanup
command) to prune worktrees/branches for done/merged tickets: merged + clean only, skipping dirty/unmerged.
