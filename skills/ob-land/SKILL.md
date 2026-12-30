---
name: ob-land
description: >
  Land an ob ticket, or the architect's chart or docs(skill) PR, through its GitHub PR. Triggers: land it, merge it,
  squash it, open the PR, State: landable (or its old alias State: ready, or
  a landable verdict on the row outside omnibus),
  handed-off after /ob-spinoff-handoff (or /ob-spinoff-done). Not blocked or
  partial. needs-human + handed-off is landable. The BUILDER runs steps
  1-4a on its own branch (check mergeability, gate, push, open the PR, hand off with the
  URL) and STOPS; it never merges. The team's SENTINEL runs steps 2-5 on the PR
  (the architect only for its own chart and docs(skill) PRs and a spike's report
  PR): gate the PR head, squash-merge, verify deployment (automatic on OmniSlash main when enabled), and close build tickets only.
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-land

Land one ob ticket onto its PR target (normally `main`) through a pull request; the team's sentinel does the merge. **Two roles, one skill, and the builder never merges its own PR.** (A chart or `docs(skill)` PR is the one case where the author merges: the architect, after its skill review.)

- **Builder** (steps 1, 2, 3, 4a): refuse checks, check mergeability, gate, land guard, push, `gh pr create`, `ob spinoff
  handoff`, hand off with the PR URL, then **stop**. No `gh pr merge`, no `ob deploy run`, no `ob close`.
- **Gating seat** (steps 2, 3, 4b, 5): the team's sentinel, or the architect, for its own chart and `docs(skill)` PRs and for a spike's report PR. "The architect" in these steps means whoever holds the gating seat. On a ticketed PR it holds the ticket, gates the PR head (plus any visual gate the repo requires),
  squash-merges the verified SHA and follows step 5. All deploy and close instructions below are subject to the deployment branch rule in step 5. The architect merges only a
  PR whose verdict is `landable` (step 1) or whose row is `handed-off`. A chart or `docs(skill)` PR, or a spike's report PR, has no `landable` verdict and no `handed-off` row, and merges on its own list below; a `needs-human` PR waits for the owner's handoff.

**All OmniSlash main paths, including charts, skill PRs, spikes and outage pushes.** Before merging into OmniSlash main or pushing directly to it under the outage exception, the gating seat confirms production readiness. Confirm backups precede migrations (already complete or enforced by the installed job), recovery access and approval for any cost or account change. Hold unsafe changes and record why before they reach main. Successful push CI can start deployment without further intervention.

**A chart or `docs(skill)` PR** has no ticket, no row and no verdict. Both exist only on OmniSlash: the architect's own edit to skill prose or other planning text there, on a `chart/...` branch (planning text for another repo goes in OmniSlash's `repos/<project>/`). The title is `docs(skill): ...` when the change is only under `skills/`, and `docs(chart): ...` otherwise. Both get the skill review. For either, the architect runs only the parts below, and skips every part that needs a ticket, a row or a verdict:

- Step 1: no refuse check applies. Skill prose is not an ops-only rebuild.
- Step 2: no leases.
- Step 3: the target check, and only the local-only checks whose paths the PR touches (normally none; the CLI docs check when it touches `apps/cli/docs/`). The land guard takes `--base $(git merge-base origin/<base> <branch>)` and the PR title as `--subject`.
- Step 4a: the PR body holds the change and the skill review record: the reviewer's model, its score and each finding's outcome. This record is the sign-off, and 4a's rule against process words does not apply to it, but no line in it starts with `State:`, `Gate:` or `Visual:`. No `ob spinoff handoff` and no `ob spinoff phase`.
- Step 4b: merge when the CI gate on the PR head is green and the skill review that `ob-architect` requires is complete. A finding still open waits for the owner, as `ob-architect` says. Skip the planned-files check. On a red gate, the architect fixes its own branch, with no sendback. The subject is the PR title plus ` (#<pr>)`. `--body-file` is the PR body as it stands, with no approval line. Run 4b's land guard with that subject and body.
- Step 5: follow the OmniSlash deployment and verification procedure and report the evidence. No `ob close`, no leases to release and no `ob note`.

**A spike's report PR.** Apply the report-only file rules in `ob-spinoff` (Spike procedure) to every revision. Reject unrelated edits, including unrelated documentation. Treat any scope violation as a red gate. Reviewed answers go directly to the architect. Only a legacy sentinel-only answer needs forwarding once. The row stays `building` without a verdict, and the builder releases its holds. Wait without leases for explicit owner acceptance of the current answer, even if CI is green or tags are missing. On feedback or drop follow `ob-architect`, Spikes. With no PR the same owner decision applies. Only after acceptance and clearing both review tags does the architect run these steps:

- Step 1: Skip the missing-verdict and ops-only checks. A live hold still refuses. When `ob issue landed` hits, confirm the accepted report was merged, identify its merge SHA and resume the full step 5 below, including deployment. Never jump straight to closure or reconcile.
- Step 2: the two `ob lease acquire` lines only, with `--holder architect-<team>`. No `ob spinoff handoff` and no `ob spinoff phase`.
- Step 3: the target check, and the local-only checks whose paths the PR touches (normally none). The verdict item does not apply. The land guard takes the row's `base_sha` as `--base` and, as `--subject`, the subject step 4b writes for this repo.
- Step 4b: merge when the CI gate on the PR head is green and the report answers the spike's `## Questions` (`ob-architect`, Spikes). It gets no skill review. Before merging or closing (also on the step 1 shortcut), verify the owner decision against the latest handoff timestamp and row in `ob show <spike>`, parent findings and accepted PR head SHA. Merge only that SHA. If the decision no longer matches after untagging, restore `ob tag <spike> for-owner needs-owner` immediately for a pending reviewed answer and ask again. A changed head, including a rebase, requires rework instead. Before sending back a conflict, red gate or changed report, run `ob tag <spike> for-owner` with `needs-owner` absent, invalidate acceptance with `ob note` naming the handoff and head, and cancel the planned merge. Release both leases and queue the failure to the same builder with `t3_thread_send`. The builder fixes on the branch, pushes, waits for green CI, repeats claims review and hands off again; the architect receives the revision directly and waits for fresh owner acceptance before starting again at step 1. A known flake follows 4b's flake rule, with the leases released while it waits. The subject follows step 4b's rule for the repo. `--body-file` is the PR body as it stands, with no `State:` line and no approval line. Run 4b's land guard with that subject and body.
- Step 5: on both first run and recovery, apply the post-merge CI and deployment branch rules below. On OmniSlash main follow the complete automatic deployment and recovery procedure in step 5. On other deployment branches, verify successful deployment of the merged SHA with `ob deploy status` or run the required deploy and confirm success. If deploying a newer tip, verify it contains the merge. Record what it settled and the PR URL with `ob note <spike>`, then release both leases with `--holder architect-<team>`. Never run `ob spinoff reconcile` on it. Once any required deployment is confirmed, recheck acceptance as in step 4b and tell the owner it is ready. Run `ob close <spike>` only on their word to close it by name (`ob-architect`, Spikes). After that, remove its worktree and branch as `ob-architect` says.

Except while GitHub is down (below), the merge is a GitHub squash of the PR, never a local squash pushed to `main`, and nobody pushes to `main`.

**GitHub outage exception for proven main targets only.** Stop if the target is unknown, is not `main`, or a fresh merge check against fetched `main` cannot confirm a clean merge. Never infer the target from an outage. When githubstatus.com shows an outage, or `gh` keeps failing, gated work may land without a PR: the architect or sentinel that gates it squashes it onto `main` and pushes. For builds, the gate, verdict (step 1), deploy and `ob close` still apply. The build's closing note says it landed without a PR because GitHub was down. A builder still never lands its own work. A chart or `docs(skill)` change has no verdict and no `ob close`: its squash commit body carries the skill review record instead of a PR body. With no PR there is no PR CI (OmniSlash main still requires push CI in step 5): run the repo's gate locally, and report the merge SHA in place of the PR URL. For an accepted spike report, skip the verdict, squash with its report PR body and follow the spike's step 5, recording the merge SHA and outage instead of the PR URL.

**CI replaces the local typecheck and test re-run.** `.github/workflows/ci.yml` runs the `gate` job on
every PR: `ob gate run`, the repo's `gate.json` (moon `:typecheck :test :lint`, the state-machine check and the workflow check, OS-210). A green `gate` check on the **current PR head SHA** is the gate for
those two tasks. Do not re-run them locally on either side: not the builder before the
push, not the architect before the merge. The local-only checks (listed in step 3) stay. A PR with no CI, a red `gate`,
or a `gate` that is missing or on an older SHA keeps the local gate.

There is no branch protection on this repo, so nothing enforces that green: the architect reads it on the PR head before
it merges (step 4b). In a repo that runs one, the other check GitHub runs on a PR is the UISlash UI review, and only on PRs that
touch the dashboard source (`apps/ob-dashboard/src/**` here). Step 4b waits for it before the merge.

Work these steps in order for your role. Each step ends when its criterion is true. Stop on a refuse.

## 1. Refuse

Stop (do not push, open or merge) when any of these is true:

- **The verdict is `blocked` or `partial`, or missing.** Where it is, by repo kind: **private omnibus** carries it as the `State:` line in the final commit and the PR body (`git log --format='%s%n%b' origin/<base>..<branch>`); **every other repo, OmniSlash included,** records it on the row with `ob spinoff state`, read with `ob spinoff gateable` or `ob spinoff show`, and git and the PR carry none. No PR for `blocked` or `partial`. `landable` is mergeable as-is; the older spelling `ready` on an older commit means the same. **`needs-human` waits:** the builder opens the PR; the architect merges only after the handoff (`/ob-spinoff-handoff`, row `handed-off`), which is the human yes. **`run` is not a verdict:** a builder's row also carries T3's run state in a separate field, and a `completed` run says the agent stopped: never that the work is landable. The verdict above is what says yes.
- **`ob issue landed <n>` hits.** For a merged OmniSlash build with an open ticket, the builder stops and alerts the gating seat. Only the gating seat resumes at step 5 under both step 2 holds and reconciles only after verification and closure. For other cases mark the row landed (`ob spinoff reconcile`). Do not open a second PR.
- **A live hold by someone else** on `ticket:<n>` or `worktree:`. Never `--force`. Wait or stop. (A builder holds its own ticket from registration; the architect acquires both before it gates, step 2.)
- **Ops-only rebuild** (no product commit on the branch).

Criterion: every refuse is false, or you stopped.

## 2. Hold

**Builder:** your registration already holds `ticket:<n>` and `worktree:<wt>`. Keep them alive with
`ob agent heartbeat <branch>` through the gate and the PR's opening. Nothing to acquire. Your handoff
(`ob spinoff handoff`, after step 4a's `gh pr create`) releases them, and that is where your part ends.

**Gating seat:** before gating the PR head, merging or cleaning up, take both holds. If either reports `held by
<someone>`, a session is mid-gate: do not proceed and do not force it.

```
ob lease acquire ticket:<n> --holder sentinel-<team> --ttl 1800   # <n> = the row's ticket ref (a per-project ref, else the bare number); --holder architect-<team> when the architect gates a spike's report PR
ob lease acquire worktree:<builder-wt> --holder sentinel-<team> --ttl 1800
# only when the row is NOT already handed-off and the human has said land:
ob spinoff handoff <n> --no-note   # not for a spike's report PR; the CI guard applies: stamp only once the PR head's CI is green
# a needs-human build is refused without --owner-yes: add it only after the owner's yes to this build
# then, handed off by you or by the builder:
ob spinoff phase <n> gating        # not for a spike's report PR; the gate has started: the row leaves "Waiting for the sentinel"
```

Same `--holder` on every later lease command. Heartbeat on a long gate. **`--no-note` whenever the gating seat
stamps:** the note goes to the team's sentinel, which is either you (a message to yourself, delivered after the land)
or a thread that would then try to gate a PR you are already gating. A builder's own handoff keeps announcing: that note is how the
sentinel learns the PR exists.

Criterion: builder, you hold the ticket and worktree; gating seat, you hold both under `sentinel-<team>` (or `architect-<team>` when the architect gates a spike's report PR).

## 3. Check the target and gate the head

Before the first push, later pushes, visual upload, PR creation, handoff and immediately before landing, check the exact head against the refreshed target. Before a PR exists use the intended base (default main). For an open PR read `gh pr view <n> --json baseRefName,headRefOid,mergeable` afresh. Use its baseRefName and verify the pushed SHA for handoff and landing. For a pending push test local HEAD. From the OmniSlash checkout run

```
bun platform/cli-coord/src/land-guard.ts --repo <checkout> --target <base> --head <sha> --merge-only
```

- Clean three-way merge (exit 0) means keep the head. Lag, shared paths, imports, dependencies and predicted overlap are advisory. Never schedule rebases, merge the target in, force-push or request another visual, local gate, review or CI run solely because the target moved. Reuse valid passes for this SHA and inputs. Verify required approvals and checks. Missing, stale, invalidated or failing evidence still needs attention.
- Only a reported merge conflict warrants `git rebase <checked-target-sha>`. Resolve by hand with `ob-resolving-merge-conflicts`. After handoff the gating seat owns conflict resolution except for spike reports. For a spike report, never rebase in the gating seat. Follow the report send-back in step 4b above to restore the hold and invalidate acceptance before the original builder resolves the conflict. Record the remote branch SHA before rewriting and use an explicit force lease only for a rewritten published branch. Validate every changed head with fresh applicable checks, visuals, reviews and approvals.
- Stop and diagnose missing refs, failed reads, unknown mergeability or conflicting answers for the same commits. Refresh and retry the comparison, never rebase on uncertainty. At landing require GitHub MERGEABLE and repeat the full guard on the verified SHA. If either ref moves, refresh the comparison before merging.

**Never `git reset --soft`, `commit-tree` or `checkout <branch> -- .`** to build the PR's content:
that keeps a stale tree and turns what `main` gained since the fork into your diff, which is how one land
once undid an earlier one. A rebase is a replay of your commits and cannot do that.

The author records local and visual passes with their SHA and inputs. The gating seat verifies those records once and runs only outstanding checks. After resolving a conflict it owns every applicable check on the new head, including local and visual checks, and obtains fresh required reviews and approvals. CI runs typecheck and tests on that SHA.

- **Typecheck and test: CI's, not a local re-run.** `ci.yml` runs `ob gate run` (the repo's `gate.json`) on the PR head.
  A green `gate` on the current head SHA is the gate for those two targets (step 4b reads it). Your local run while
  building is your own feedback, not a second required pass. Only when there is no CI, the `gate` is red, or it is
  missing or on an older SHA: run the local gate, `taskslash moon :typecheck :test` where `taskslash status --json` exits 0
  (the TaskSlash daemon admits each task against the machine; the client on PATH is used only when its `status --json` answers, else `~/.cargo/bin/taskslash`),
  else `ob gate run` (a commit already gated here is a cache hit; unchanged moon tasks are cache hits; `TMPDIR=~/.cache/tmp` for a long run).
- **A cache hit IS a gate result, local or remote.** moon keys each task on a hash of its command, args, declared inputs, env, dependencies and toolchain, and replays the recorded result, so a task shown as `cached` means *exactly these inputs already passed here*, and `cached from remote` means *exactly these inputs already passed in main's CI* (only a push to `main` can write the remote cache host; a pull request or a local run cannot). Reach for `--force` only on a *suspected* stale or foreign cache (a moon upgrade, a remote entry you have reason to doubt). What no cache answers stays below: the docs, the migration fingerprint read, the second cli-db run and the visual gates.
- **Local-only checks, verify on the current head and run if owed (CI does not run them):**
  - App change: `bunx moon run <app>:build`.
  - CLI db/store (`apps/cli/src/db/**`, the store, or `platform/cli-db`): `bunx moon run cli-db:test` **twice**, the second with `--force` (otherwise it is a cache hit). CI runs it once; the second run is the flake check.
  - The CLI docs surface matches (`ob --help` + `apps/cli/docs/`); the migration fingerprint moved only additively; the verdict (step 1) is landable.
  - Visual gates, where the repo has one (step 6 and the repo's `AGENTS.md`).
  - When you ran the local gate instead of CI: that the affected *set* is the one you meant, and that any failing test NAMES match the target's (run the target's failing projects: that turns "3 tasks failed" into "no new failures").

**An architect** takes a compressed verdict (pass/fail, failing target, error text) and
does not paste moon output into its transcript.

Then **run the land guard against the subject the squash will carry**:

```
bun platform/cli-coord/src/land-guard.ts --repo <checkout> --target <base> --head <verified-sha> --branch <branch> --base <row base_sha> \
  --subject "feat(OB-N): <title> (#<pr>)"     # before the PR exists, check it without the (#<pr>) suffix
```

Use the verified branch ref in that checkout for scope (the fetched remote ref at landing). The guard compares the verified SHA with the fetched target (exit 0 ok, 1 refused, 2 could not check; a 2 is "unknown",
never "fine"). It refuses when the head restores the pre-image of a path one of the last 100 target
commits changed (the stale-tree shape above) and, given `--branch`, when it touches a path outside the builder's own
diff. `--base` is the row's `base_sha` (`ob spinoff show <n> --json`). `--subject` checks the squash
subject GitHub will write rather than your head commit's, by the same validator the repo's commit-msg
hook runs. **This is the only place the guard runs on a PR land:** the pre-push hook fires only for a push
to `main`, and a GitHub squash never pushes `main` from a checkout. `--allow-revert <sha>` is for a land
that deliberately undoes that commit.

Criterion: the verified head merges cleanly into the current target, the applicable local checks pass and typecheck and test are green
on CI's `gate` for the pushed head (or, with no usable CI, on the local gate); guard exit 0; docs match if the CLI changed.

**A flaky test.** A test that fails and then passes on the same code is not a gate result either
way. The builder reports it to the architect (`ob-spinoff`, step 3) instead of rerunning past it; the architect tickets it at
priority `flake` (its own level, between urgent and high) and puts it at the front of the queue, behind only a critical or an urgent (`ob-architect`, Flaky tests come first).

## 4a. Builder: push, open, hand off, stop

```
git push -u origin <branch>      # a rebased branch that was pushed before: --force-with-lease, never --force
gh pr create --base <base> --head <branch> --title "<type>(<REF>-N): <title>" --body-file <file>
```

The PR title is the squash subject, so it is a ticket-scoped Conventional Commit and keeps the builder's
type (`feat` / `fix` / `chore` / …; the scope may be the per-project ref, `feat(<REF>-12)`). The body
is the commit body, written in ASD-STE100 Simplified Technical English: the problem (an opening paragraph, no heading), `## What changed` (the change in plain language, never a list of files or functions), `## Before` and `## After` (one real case before and after) and `## Testing`. ob-spinoff 4c has the full rules, with the cases for a new feature, a refactor, a chore, docs and a spike report, screenshot URLs only, and commands shown without wrappers. Omit file and function inventories from the narrative. Never fabricate evidence or revert code to recreate the old case. Use words when no capture exists. On omnibus, for a build, it then has `## Skeptical review` (once the review has run), the verbatim declared scope block if present, `## Done check` and the `State:` and `Gate:` lines (step 1). **No AI attribution** in the
title or the body. A builder on a T3 thread then registers the PR with `link_pull_request` unless T3 already linked it. Immediately apply the T3 thread title rule in ob-spinoff §4c to put the PR number between the ticket and task description. The CI wait below
(`pr-wait`) marks the row as waiting on CI (phase `pr_ci`, OS-285) when it starts on a building row's PR, so a
push after a review round marks it again. A sent-back row stays in `updating_pr`; a refusal is one stderr line, not a stop.

**Every repo except omnibus: nothing of ob in the PR.** The title is `<type>(<area>): <subject>` with no ticket ref.
The body has the same five parts (the problem, `## What changed`, `## Before`, `## After`, `## Testing`), in ASD-STE100, never a list of files and functions, with no `State:`, `Gate:` or `Visual:` line, no architect, builder, spinoff, omnibus, `ob` or `AGENTS.md`. On OmniSlash, whose product is `ob`, the text may name an `ob` command or file the change is about; a ticket ref, a verdict line and the process words stay out.
The verdict goes on the row (`ob spinoff state <ticket> <verdict> --gate '<line>'`), and the Done check and review go on the
ticket with `ob spinoff handoff <ticket> --report <file>`, where the architect reads them (`ob-spinoff` §4c). The handoff
refuses a branch, commit or PR that carries ob, and the land guard refuses the same in a squash subject or body. On OmniSlash both refuse only a `State:`, `Gate:` or `Visual:` line.

**Wait for CI before the handoff.** `~/.claude/skills/ob-babysit-pr/scripts/pr-wait <N> --until green` until every check on the PR head is green (PixelSlash is a review, not CI: `ob-babysit-pr`): a pending PixelSlash review is named as owed, not waited on; a failed one blocks. A failing check
is fixed on the branch (push, watch again) or reported as a flake (`ob-spinoff` §3), never handed off, and "I think it is done" is not
the trigger. `ob spinoff handoff` reads the rollup and refuses a pending or failing PR, a PR head that is not your HEAD and a `gh` it
cannot read (`COULD NOT READ CI`); `--ci-unchecked '<why>'` is the recorded override for a CI that cannot be read at all.

Then `ob spinoff handoff <n> --note '<one-line summary>'` for a `landable` verdict (a `needs-human` row waits for
the human's `/ob-spinoff-handoff`, which passes `--owner-yes`; a builder never passes it on its own), and **hand off with the PR URL. Stop.** The builder runs no `gh pr merge`,
no `ob deploy run` and no `ob close`, however green its gate and however much of the turn is left. If it
merged, it skipped the architect's gate (one builder merged its own PR past the PixelSlash check this way).
`blocked` / `partial` open no PR.

Criterion: the PR is open, its CI is green on the head, the handoff is sent with the PR URL, you have stopped.

## 4b. Gating seat: gate, wait, merge

**A model trial pair (the trial has ended, so this applies only to a pair still recorded): land the winner only.** `ob spinoff gateable` lists a pair as one entry with both row ids. Record the
blind verdict first (`ob spinoff trial record <ref> ...`, see `ob-architect`, Model trial); it marks the loser's row failed with
`lost trial pair <n>`. Close the loser's PR with `gh pr close <pr> --delete-branch --comment 'lost trial pair <n>'`, then gate and
merge the winner's PR as below. Never merge both legs.

A chart or `docs(skill)` PR, or a spike's report PR, merges on its own list at the top of this skill, not on this one. Merge only when the verdict is `landable` or the row is `handed-off`, and all of these hold: on a builder's PR, every `## Done when` item passes against the builder's `## Done check` or is waived (an unmet one goes back, step 5), the PR head passed the CI gate (below) and the
local-only checks in step 3, plus any visual gate the repo's `AGENTS.md` names, and the UI review wait (if it applied)
passed.

**Planned files against merged files.** Compare the PR's files (`gh pr diff <pr> --name-only`) with the
`files` on both sealed sheets of the ticket's last `go` check. `ob spinoff gateable` and `ob spinoff show` print that
comparison against the branch diff as a `files:` line, with `(read why: under half the planned files touched)` when under half were touched. When under half the planned files were touched, or the
PR touches files the ticket's `## Box` or `## Do not` rules out, read why before you merge and say it in the close note.
File drift was the one mechanical signal in the audit that tracked misses (12.5% with under half touched, against 4%
with all of them).

**CI gate.** Read the `gate` check on the PR head SHA, not on a branch name or an older push:

```
SHA=$(gh pr view <pr> --json headRefOid -q .headRefOid)
gh api "repos/{owner}/{repo}/commits/$SHA/check-runs" -q '.check_runs[] | select(.name=="gate") | "\(.status) \(.conclusion)"'
```

- **`completed success`:** typecheck and test are gated. Skip the local typecheck and test run; verify step 3 evidence and run only checks still owed.
- **`completed failure`:** back to the builder: `ob spinoff sendback <ref> --note '<the failing check and what to fix>'`. It moves the row to
  building, posts the note into the builder's thread and takes the row off `ob spinoff gateable`; release your `ticket:` and `worktree:` holds with the same `--holder` (the builder's
  step 1 waits on a live hold); the builder fixes on the branch, pushes, and runs
  `ob spinoff handoff` again, which sends you a new note (the note is keyed on the head SHA, so the new commit is never dropped as a repeat).
- **No `gate` line, `in_progress`, or a SHA that is not the head:** not a pass and not a failure. Wait and read again,
  or, if the repo has no CI at all, run the local gate and say so in the close note. An empty result is never a pass.

- **A failure that is a known flake** (an open flake ticket names it, or the same code went green on a rerun): you may
  rerun the job (`gh run rerun <id> --failed`) to read a real result, but a green rerun does not clear the merge. Merge past a
  known flake only with the owner's go for that PR, asked through a push notification; without it the PR waits for the flake's fix. A flake not
  yet ticketed is ticketed first, at priority `flake` (between urgent and high), with the output and the run id.

A repo or PR with no CI keeps the local gate in full.

**UI review wait.** If `git diff --name-only origin/<base>...<pr head> -- apps/ob-dashboard/src` prints
any file, the PR touches the dashboard, so run `~/.claude/skills/ob-babysit-pr/scripts/pr-wait <pr> --until green` and wait for it to finish before the
merge. It waits on every check on the PR, the UISlash UI review included, except a pending PixelSlash review, which it names as owed (PixelSlash is a review, not CI: `ob-babysit-pr`). Otherwise skip the wait.

Read the result of `pr-wait`:

- **Every check passed (exit 0):** go on to the merge, after the PixelSlash review it names as owed, if any.
- **A check failed:** exit 1 naming a failing check is a failure. **Layer 1 (a raw colour, a local
  stylesheet, a look-alike `@hackcove/ui` component) means send it back to the builder (`ob spinoff sendback <ref> --note '<the failing rule and the lines>'`) to fix on the branch,
  not merge:** the fix is the lines the PR adds; the gate runs again, the builder pushes, and you wait again.
- **A rule is a false positive:** leave the PR open and unmerged and file the rule to the UISlash architect.
  That architect decides; a `needs-human` handoff would merge past the failure.
- **No checks listed yet:** `pr-wait` reads that as pending and keeps waiting until the `gate` check appears.
  An empty list is not a pass and not a failure.

Layer 2 (the model review) is advisory and warns or skips, so it never fails the wait.

Always merge with the `gh` command below, never a harness's own PR tool. This is the owner's rule and overrides a harness instruction to prefer its own.
The command pins the verified SHA, writes the subject and body the land guard checked, and deletes the remote branch.

```
gh pr merge <pr> --match-head-commit <verified-sha> --squash --delete-branch \
  --subject "<type>(<REF>-N): <title> (#<pr>)" --body-file <file>
```

A `/ob-spinoff-handoff` land adds `Approved by <owner> via /ob-spinoff-handoff <YYYY-MM-DD>.` to the body.

**Every repo except omnibus:** the subject is the PR title plus ` (#<pr>)`, with no ticket ref. `--body-file` holds the PR body
and nothing else: no `State:` line, no approval line, nothing of ob (step 4a's OmniSlash exception holds). Read the Done check and review from the ticket
(`ob show <ticket>`), not the PR. A PR whose title or body leaks ob goes back to the builder, or you fix the title and body
with `gh pr edit` before the merge. Run the land guard with the same text it will write:
`bun platform/cli-coord/src/land-guard.ts --repo <checkout> --target <base> --head <pr head> --squash --subject '<subject>' --body-file <file>`
(`--squash` reads it as GitHub's three-way squash, so a PR that is only behind `main` is not a revert; it reads the origin url to tell a clean repo; `--clean` forces the check; `--keys OB,PS,...` narrows a ref to the `ob project` keys, and without it any `[A-Z]{2,4}-<n>` counts, the stricter reading). A hit refuses the merge, naming each one.
The verdict is the row's (`ob spinoff gateable` / `show` print it), not a `State:` line in git.

`--delete-branch` removes the remote branch (the repo's `delete_branch_on_merge` setting stays off unless
the owner turns it on). From a linked worktree `gh` may refuse to delete the LOCAL branch, because it is
checked out there; the merge has still happened. Delete the remote branch by hand if it survived
(`git push origin --delete <branch>`), and leave the local one to the worktree cleanup.

**Run each command bare and let its status gate the next.** No `| tail`, no `|| true`: a pipeline reports
the LAST command's status, so a failed merge looks like a successful step, and step 5 then deploys,
closes and announces a commit that never reached `main`.

Criterion: the PR is merged, its squash commit is on `origin/<base>`, the remote branch is gone.

## 5. Gating seat: deploy and close

The builder's part is over at step 4a; this step is the architect's.

Confirm the landing first:

```
git fetch origin refs/heads/<base>:refs/remotes/origin/<base>
git merge-base --is-ancestor <squash-sha> refs/remotes/origin/<base>
```

For OmniSlash main use the push CI and waiting rules below. For other cases verify required post-merge CI for that squash SHA on the actual target. Stop on missing or failing required results.

**Deployment branch rule.** If the target is not the repo’s deployment branch (normally main), record the target, squash SHA and CI result. Do not deploy from it. For work explicitly complete on that branch, record that no deployment occurred and close build tickets only. Otherwise leave the ticket open and track promotion through a PR to the deployment branch. Release the holds below. Resume production verification and closure only after the change lands there.

**OmniSlash main, including ticketless changes and outage recovery.** When enabled, the private listener deploys automatically. Do not race it. Use this procedure instead of the manual production instructions for other projects.

1. Fetch main. Prove the squash is its ancestor if the tip advanced. Check the latest push for this tip (a verified descendant suffices). Read `/repos/slashsuite/omnislash/actions/workflows/422445647/runs?branch=main&event=push&head_sha=<full-tip>&per_page=100` through GitHub REST. Require unique positive integer run numbers, positive integer IDs and attempts and every listed run to match this repository as source and destination, `.github/workflows/ci.yml`, event, branch and SHA. Require completed success for the highest run number and for both `gate` and `tla` in `/repos/slashsuite/omnislash/actions/runs/<id>/attempts/<run_attempt>/jobs?per_page=100`. Reject incomplete lists, ties or duplicate jobs. Require exactly one of each required job matching run ID, attempt and full SHA. Investigate missing push runs. No deployment or closure without qualifying push CI.
2. Check the evidence in 3 first. If complete, skip dispatch and host inspection. Otherwise check host `systemctl status omnislash-ci-deploy.{timer,service}` and the journal for recent checks and the next timer activation. Wait for automatic deployment when healthy. Before installation use manual fallback below. Investigate unexpected inactivity and respect intentional holds. Without host access request operator evidence or record a blocker. Never infer absence.
3. Poll `ob deploy status --json` every minute while pending and heartbeat held leases. Require target `omnislash`, exact tip SHA, result `ok` and `smoke.verified: true` since the latest attempt. Check that `curl -fsS "$DASHBOARD_ORIGIN/"` succeeds using the trusted production dashboard origin from the installed job’s OMNISLASH_DEPLOY_ORIGIN and its single `build-commit` meta value equals the full SHA. Refresh main on each pending poll (including CI) and immediately before success. Repeat from 1 on movement or stale-pin refusal.
4. On failure, unavailable evidence or ten minutes without progress inspect listener and deploy journals and durable intent. Allow active jobs to finish. Pending CI, rate limits, explicit busy and DNS or connect failures await later polls. Treat timeouts, lost replies and unexpected responses as uncertain. Never replay an uncertain start. Retry transient evidence reads first. For an unserved consumed attempt or confirmed missing jobs in a completed attempt, resolve the cause and rerun all jobs on the push run. For a served tip with invalid deployment or smoke evidence, diagnose both separately, report the failed step and correct the cause before manual recovery.
5. **Manual fallback only.** Have the operator confirm deployment is permitted, record timer state, ensure the timer is absent or inactive and wait for the listener to finish. Hold the exclusive listener lock through intent and request checks, reservation and dispatch as documented below. For an unserved consumed attempt require a new qualifying green attempt. Confirm no pending or active request and that fresh evidence is still needed. After check 1 and before any manual dispatch, persist the attempt as described in `ops/deploy/README.md` so timer restoration cannot replay it. Recheck main and dispatch only the reserved SHA (restart qualification and reservation on movement). Run `ob deploy run --sha <full-current-tip>` (OmniSlash only). If the API is down the last resort is `ob deploy run --ssh --sha <full-current-tip>`, which writes the pin before starting the unit. After a lost reply check status, journals and request state. Reuse a manual reservation only under the same lock after proven nonacceptance with no outstanding request and a still unserved tip or missing fresh smoke. Repeat verification. Once safe the operator restores any previously active timer or hands off why it remains stopped. See `ops/deploy/README.md`.

Append squash and served SHAs, ancestry if different, push CI, result, smoke and dashboard evidence to the closing note below, spike note or ticketless report. When investigation shows progress needs external intervention or prolonged cooldown, stop polling. Record the blocker, resume trigger, merged but unverified SHA and outstanding checks, leave the ticket open, release held leases under their holder and resume step 5 under renewed holds after recovery.

**Other projects.** The thread that gated and merged the PR runs the repo-specific deploy its `repos/<project>/AGENTS.md` names before `ob close`.

**For other projects, production is the gating thread's call, not the owner's.** A ticket or rule that says only the owner deploys a site or service does not hold: the gating thread decides whether a merged change goes to production, runs the deploy itself (`deploy.sh --production`, `wrangler deploy`, the repo's own), then runs the post-deploy smoke and reads the live result. Deploy when the change is merged, gated and safe to show; hold it, and say why on the ticket, when it is not (a half-built feature, a data migration that needs a backup first). Asking the owner whether to deploy is not needed; a cost or account change (a plan upgrade, a new paid service) still is.

Then, for a build:

```
ob close <n> --note 'gate: CI gate success on <sha> (typecheck+test); local-only: <what ran>; done: <checked myself>; on builder evidence: <items>; taste: <whose yes>; waived: <none or what, why>; <PR URL>'
ob spinoff reconcile
ob lease release ticket:<n> --holder sentinel-<team>   # the holder from step 2: architect-<team> if the architect took the leases
ob lease release worktree:<wt> --holder sentinel-<team>
```

The builder's own holds were already released by its handoff (`ob lease status` shows what is left; release
only what is still yours). When the builder is gone, also run `ob agent done <builder> --note '<what it left behind>'`.

`ob close` closes the linked GitHub issue too, and **records WHY on the ticket's Decisions trail**,
which `ob show <n>` prints. Say what was gated and anything waived in one line. The note stays local.

**That note is the sign-off.** On a team ticket, the sentinel also saves each verified checkbox on the ticket as described in `ob-sentinel`. Before closure reread the ticket and confirm the saved marks match the evidence, including any deployment items. Read the builder's `## Done check` against the ticket's `## Done when` before you merge: each item is either passed with evidence or sent back. The note names what you checked yourself, what you took on the builder's evidence, anything waived and why, and whose yes each taste item got.

**A gap beside the change: ticket it and merge, or send it back.** When the gate turns up something the Done items did not ask for (a test that cannot catch a regression, a bug the change did not cause, an extra fix or install step another repo needs), the gating thread decides itself. When the change is wrong or a Done item is unmet, send it back (`ob spinoff sendback`). When the change is right and the gap sits beside it, file the follow-up ticket yourself on that repo's tracker (`ob add ... --project <slug>`, with what you saw and its own `## Done when`), merge the change, and name the new ticket in the close note. Do not leave it as a suggestion for another thread to file.

**Record a miss the check let through.** When a Done item is unmet at the gate, or you send a PR back for something the ticket text should have said, add one line to the ticket: `ob note <ticket> 'check-miss: <criterion> <pattern>'` (for example `check-miss: done needs-outside-access`). The next audit reads misses from the store instead of rebuilding them from close notes.

`ob close` runs from the architect's checkout, so it withdraws a readying note still queued in the architect thread,
tells each builder thread it landed (with an "end your turn now" stop), then settles those
threads. (The skip for a close run from the builder's own worktree stays in the code, but a builder
no longer runs the close.)

**A late note is stale, and it says so itself.** The note carries `row: <id> · <status> (as
composed)` and `composed: <iso>`, and names the checks that settle it (`ob spinoff show <row>`, `ob spinoff
gateable`). An architect that reads one for a ticket already merged and closed has nothing to gate.

Report the PR URL and the merge SHA.

Criterion: OmniSlash main passes step 5 for the squash or a verified descendant (elsewhere the squash SHA is deployed and recorded `ok` on the deployment branch), build ticket closed if applicable, leases
released under the same holder (a chart or `docs(skill)` PR has no item to close and no leases to release), the PR URL reported.
