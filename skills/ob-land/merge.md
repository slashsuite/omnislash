## 4b. Gating seat: gate, wait, merge

**A model trial pair (the trial has ended, so this applies only to a pair still recorded): land the winner only.** `ob spinoff gateable` lists a pair as one entry with both row ids. Record the
blind verdict first (`ob spinoff trial record <ref> ...`, see `ob-architect`, Model trial); it marks the loser's row failed with
`lost trial pair <n>`. Close the loser's PR with `gh pr close <pr> --delete-branch --comment 'lost trial pair <n>'`, then gate and
merge the winner's PR as below. Never merge both legs.

A chart or `docs(skill)` PR, or a spike's report PR, merges on its own list in SKILL.md, not on this one. For ordinary builds require a `handed-off` row with either `landable` or verified lead approval for this exact `needs-human` revision. Only [Sentinel recovery](holds.md) may stamp a missing handoff on explicit direction from the lead for an inactive Builder with both holds absent and no work in flight. Confirm the handoff before gating. Merge only when all of these hold: on a builder's PR, every `## Done when` item passes against the builder's `## Done check` or is waived (send unmet items back before merge), the PR head passed the CI gate (below) and the
local-only checks in step 3, plus any visual gate the repo's `AGENTS.md` names, and the UI review wait (if it applied)
passed.

**Build rows.** Apply the [acceptance check](../ob-acceptance-review/SKILL.md#verify-before-handoff-and-merge) immediately before the pinned merge, including outage recovery.

**Planned files against merged files.** Compare the PR's files (`gh pr diff <pr> --name-only`) with the
`files` on both sealed sheets of the ticket's last `go` check. `ob spinoff gateable` and `ob spinoff show` print that
comparison against the branch diff as a `files:` line, with `(read why: under half the planned files touched)` when under half were touched. When under half the planned files were touched, or the
PR touches files the ticket's `## Box` or `## Do not` rules out, read why before you merge and say it in the close note.
File drift was the one mechanical signal in the audit that tracked misses (12.5% with under half touched, against 4%
with all of them).

**A gap beside the change: ticket it and merge, or send it back.** When the gate turns up something the Done items did not ask for (a test that cannot catch a regression, a bug the change did not cause, an extra fix or install step another repo needs), the gating thread decides itself. When the change is wrong or a Done item is unmet, send it back (`ob spinoff sendback`). When the change is right and the gap sits beside it, file the follow-up ticket yourself on that repo's tracker (`ob add ... --project <slug>`, with what you saw and its own `## Done when`), merge the change, and name the new ticket in the close note. Do not leave it as a suggestion for another thread to file.

**Record a miss the check let through.** When a Done item is unmet at the gate, or you send a PR back for something the ticket text should have said, add one line to the ticket: `ob note <ticket> 'check-miss: <criterion> <pattern>'` (for example `check-miss: done needs-outside-access`). The next audit reads misses from the store instead of rebuilding them from close notes.

**CI gate.** For any pending check follow `ob-babysit-pr`. In T3 start one `watch_pull_request` if needed and end the turn. On wake reuse the watch and recheck the current head. For ticketed work verify both step 2 leases before resuming. Reacquire expired leases under the original holder. Stop if another holder owns either. Never poll or run a parallel shell watcher. Unwatch when relinquishing the PR. Elsewhere use the supported shell wait.

Read the `gate` check on the PR head SHA, not on a branch name or an older push:

```
SHA=$(gh pr view <pr> --json headRefOid -q .headRefOid)
gh api "repos/{owner}/{repo}/commits/$SHA/check-runs" -q '.check_runs[] | select(.name=="gate") | "\(.status) \(.conclusion)"'
```

- **`completed success`:** typecheck and test are gated. Skip the local typecheck and test run; verify step 3 evidence and run only checks still owed.
- **`completed failure`:** back to the builder: `ob spinoff sendback <ref> --note '<the failing check and what to fix>'`. It moves the row to
  building, posts the note into the builder's thread and takes the row off `ob spinoff gateable`; release your `ticket:` and `worktree:` holds with the same `--holder` (the builder's
  step 1 waits on a live hold); the builder fixes on the branch, pushes, and runs
  `ob spinoff handoff` again, which sends you a new note (the note is keyed on the head SHA, so the new commit is never dropped as a repeat).
- **No `gate` line, `in_progress`, or a SHA that is not the head:** not a pass and not a failure. Use the wait above,
  or, if the repo has no CI at all, run the local gate and say so in the close note. An empty result is never a pass.

- **A failure that is a known flake** (an open flake ticket names it, or the same code went green on a rerun): you may
  rerun the job (`gh run rerun <id> --failed`) to read a real result, but a green rerun does not clear the merge. Merge past a
  known flake only with the lead's go for that PR, asked through a push notification; without it the PR waits for the flake's fix. A flake not
  yet ticketed is ticketed first, at priority `flake` (between urgent and high), with the output and the run id.

A repo or PR with no CI keeps the local gate in full.

**UI review wait.** If `git diff --name-only origin/<base>...<pr head> -- apps/ob-dashboard/src` prints
any file, wait for all dashboard checks including UISlash review. Use the CI wait above. Outside T3 use `~/.claude/skills/ob-babysit-pr/scripts/pr-wait <pr> --until green` where supported. A pending PixelSlash review still needs separate clearance before merge. Otherwise skip this additional dashboard wait.

Interpret the check results (exit codes apply to the shell helper only).

- **Every check passed (exit 0):** go on to the merge, after the PixelSlash review it names as owed, if any.
- **A check failed:** exit 1 naming a failing check is a failure. **Layer 1 (a raw colour, a local
  stylesheet, a look-alike `@hackcove/ui` component) means send it back to the builder (`ob spinoff sendback <ref> --note '<the failing rule and the lines>'`) to fix on the branch,
  not merge:** the fix is the lines the PR adds; the gate runs again, the builder pushes, and you wait again.
- **A rule is a false positive:** leave the PR open and unmerged and file the rule to the UISlash architect.
  That architect decides; a `needs-human` handoff would merge past the failure.
- **No checks listed yet:** `pr-wait` reads that as pending and keeps waiting until the `gate` check appears.
  An empty list is not a pass and not a failure.

Layer 2 (the model review) is advisory and warns or skips, so it never fails the wait.

Always merge with the `gh` command below, never a harness's own PR tool. This is the lead's rule and overrides a harness instruction to prefer its own.
The command pins the verified SHA, writes the subject and body the land guard checked, and deletes the remote branch.

```
gh pr merge <pr> --match-head-commit <verified-sha> --squash --delete-branch \
  --subject "<PR title> (#<pr>)" --body-file <file>
```

Only on private omnibus, a `/ob-spinoff-handoff` land adds `Approved by <owner> via /ob-spinoff-handoff <YYYY-MM-DD>.` to the body.

**Every repo except omnibus:** the subject is the PR title plus ` (#<pr>)`, with no ticket ref. `--body-file` holds the PR body
and nothing else: no `State:` line, no approval line, nothing of ob (step 4a's OmniSlash exception holds). Read the Done check and review from the ticket
(`ob show <ticket>`), not the PR. A PR whose title or body leaks ob goes back to the builder, or you fix the title and body
with `gh pr edit` before the merge. Run the land guard with the same text it will write:
`bun platform/cli-coord/src/land-guard.ts --repo <checkout> --target <base> --head <pr head> --squash --subject '<subject>' --body-file <file>`
(`--squash` reads it as GitHub's three-way squash, so a PR that is only behind `main` is not a revert; it reads the origin url to tell a clean repo; `--clean` forces the check; `--keys OB,PS,...` narrows a ref to the `ob project` keys, and without it any `[A-Z]{2,4}-<n>` counts, the stricter reading). A hit refuses the merge, naming each one.
The verdict is the row's (`ob spinoff gateable` / `show` print it), not a `State:` line in git.

`--delete-branch` removes the remote branch (the repo's `delete_branch_on_merge` setting stays off unless
the lead turns it on). From a linked worktree `gh` may refuse to delete the LOCAL branch, because it is
checked out there; the merge has still happened. Delete the remote branch by hand if it survived
(`git push origin --delete <branch>`), and leave the local one to the worktree cleanup.

**Run each command bare and let its status gate the next.** No `| tail`, no `|| true`: a pipeline reports
the LAST command's status, so a failed merge looks like a successful step, and step 5 then deploys,
closes and announces a commit that never reached `main`.

Criterion: the PR is merged, its squash commit is on `origin/<base>`, the remote branch is gone.
