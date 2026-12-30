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
gh pr create --base <base> --head <branch> --title "<PR title from ob-spinoff §4c>" --body-file <file>
```

Use the Conventional Commit title and body rules in `ob-spinoff` §4c. Scope the title by area except on private omnibus, which uses the ticket ref. The body
is the commit body, written in ASD-STE100 Simplified Technical English: the problem (an opening paragraph, no heading), `## What changed` (the change in plain language, never a list of files or functions), `## Before` and `## After` (one real case before and after) and `## Testing`. ob-spinoff 4c has the full rules, with the cases for a new feature, a refactor, a chore, docs and a spike report, screenshot URLs only, and commands shown without wrappers. Omit file and function inventories from the narrative. Never fabricate evidence or revert code to recreate the old case. Use words when no capture exists. On omnibus, for a build, it then has `## Skeptical review` (once the review has run), the verbatim declared scope block if present, `## Done check` and the `State:` and `Gate:` lines (step 1). **No AI attribution** in the
title or the body. A builder on a T3 thread then registers the PR with `link_pull_request` unless T3 already linked it. Immediately apply the T3 thread title rule in ob-spinoff §4c to put the PR number between the ticket and task description. Outside T3 the shell wait
(`pr-wait`) marks the row as waiting on CI (phase `pr_ci`) when it starts on a building row's PR, so a
push after a review round marks it again. A sent-back row stays in `updating_pr`; a refusal is one stderr line, not a stop.

**Every repo except omnibus: nothing of ob in the PR.** The title is `<type>(<area>): <subject>` with no ticket ref.
The body has the same five parts (the problem, `## What changed`, `## Before`, `## After`, `## Testing`), in ASD-STE100, never a list of files and functions, with no `State:`, `Gate:` or `Visual:` line, no architect, builder, spinoff, omnibus, `ob` or `AGENTS.md`. On OmniSlash, whose product is `ob`, the text may name an `ob` command or file the change is about; a ticket ref, a verdict line and the process words stay out.
The verdict goes on the row (`ob spinoff state <ticket> <verdict> --gate '<line>'`), and the Done check and review go on the
ticket with `ob spinoff handoff <ticket> --report <file>`, for the gating seat (`ob-spinoff` §4c). The handoff
refuses a branch, commit or PR that carries ob, and the land guard refuses the same in a squash subject or body. On OmniSlash both refuse only a `State:`, `Gate:` or `Visual:` line.

**Wait for CI before handoff.** Follow `ob-babysit-pr` and `ob-spinoff` §4d. In T3 use one native watch and resume on wake. In other supported harnesses use `pr-wait <N> --until green`. Verify green CI on the exact head. A pending PixelSlash review remains owed and a failed one blocks. Fix failures or report flakes. Reserve `--ci-unchecked '<why>'` for genuinely unreadable CI.

For a landable build run the full `ob spinoff handoff` command in `ob-spinoff` §4d, including tier fit and the same report outside omnibus. A needs-human build waits for owner approval under §4d. Never self-approve. Blocked and partial builds open no PR. Hand off with the PR URL and stop. Never merge, deploy or close as the builder.

## 4b. Gating seat: gate, wait, merge

Before merging, read [merge checks](merge.md) beside this skill. Apply the exceptions above. Confirm scope, evidence, exact head CI, required visual clearance, production readiness and the squash guard. Hold failures. Verify the merge result before step 5.

## 5. Gating seat: deploy and close

After merge or on recovery, read [deployment and closure](deploy.md) beside this skill. Verify push CI and the deployment branch rule before closure. When deployment is required, also verify the served revision and required smoke evidence. If blocked, record the merged SHA, missing proof and resume trigger, release holds under their holder and keep the ticket open.
