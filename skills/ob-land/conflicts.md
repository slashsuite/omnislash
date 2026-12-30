# Resolve a confirmed conflict

Follow [landing step 3](SKILL.md#3-check-the-target-and-gate-the-head) for the responsible person, target, permissions, checkout and send-back rules. A spike report goes back to its original Builder. Preserve the pre-rewrite remote SHA.

1. Before starting, verify the branch, assigned checkout, clean status and conflicting revisions. If a merge or rebase is already in progress, inspect its state, original commits, index and worktree first. Never take over an unrelated operation. Stop if you cannot distinguish existing edits from the resolution.
2. Read both changes and their requirements. Preserve both intents. If they disagree on behaviour, scope or authority, leave the operation recoverable, report the files and ask the Architect. Do not guess, reset, abort or publish while blocked.
3. Resolve only the agreed paths. Regenerate lockfiles with the project tool. Stage each resolved path explicitly with `git add -- <path>` or `git rm -- <path>`. Inspect the complete staged diff for unrelated edits, including already staged paths. Check `git diff --name-only --diff-filter=U` and `git diff --cached --check` before continuing.
4. Continue the existing operation with `git rebase --continue` or `git merge --continue` as appropriate. Repeat for each conflict. Verify the resulting diff against the refreshed target and original scope. Return to the caller for fresh gates, independent review and applicable approvals on the changed revision. Never reuse a prior approval or push from this procedure.
