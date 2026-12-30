---
name: ob-acceptance-review
description: Check a completed build against owner intent through independent review. Verify the evidence at handoff and before merge.
---

# Acceptance review

Use for ordinary builds, including `needs-human`. Keep [spike claims](../ob-skeptical-review/claims.md), [blind trials](../ob-skeptical-review/blind.md) and [ticketless planning](../ob-land/planning.md) on their own paths.
**No diff.** Only for an eligible scan or measurement outside private omnibus with no commit ahead of main, replace the build rounds and all PR-specific checks below and in handoff with this procedure. In `## Skeptical review` and the readying note record `no diff`, unchanged full SHA, method, results and proof per item. Omit runs, scores and reader counts. Verify the clean unchanged checkout, row, report and verdict at handoff. The gating seat independently verifies the method and results before closure. No merge or deployment.

## Builder before publication

1. Compare the current ticket with the launch and approved requirements. Stop for the architect on changed intent, scope, exclusions or proof requirements. Reconcile the design and repeat readiness before resuming changed work. In the [existing report](../ob-spinoff/SKILL.md) map every Done when item in order to the implementation, command or capture, actual result and what it proves. Include regressions and visible states. Separate post-deploy checks. Keep the report private under the existing omnibus exception.
2. Commit the complete change. Gate it. Record full HEAD, tree, checked target ref and SHA and merge base for each round under `## Skeptical review`. Check before and after each run in the assigned checkout. Stop on command failure, dirty output, missing files or movement.

   ```bash
   git status --porcelain --untracked-files=all
   git rev-parse HEAD 'HEAD^{tree}' "${checked_target_sha:?}^{commit}"
   git merge-base HEAD "$checked_target_sha"
   ```

3. Run [skeptical review](../ob-skeptical-review/SKILL.md) once as the independent code and acceptance review. Use its driver, reader selection, escalation, failure and credit rules throughout. Record run IDs and reader results. Check the saved briefs contain the current ticket requirements and complete diff. Read the criterion lines yourself. Require independent coverage of every item on the final revision. For any item missing or unchecked across the successful readers, identify the exact proof for independent verification by the gating seat before merge. A blank or incomplete code review cannot pass as an evidence referral. Resolve every contradiction through its matching `wrong:` finding even if another reader passed the item. Stop and escalate any unmatched contradiction before declaring zero open. Never treat a score as acceptance.
4. Fix or rebut each finding through the driver's answer rounds. Re-gate fixes first. Require explicit confirmation from the originating reader for each answer. If a reply rejects or omits an answer without a finding the driver can route, stop and escalate the unresolved item. Preserve the history. Except for a documented required paid skip under [credit handling](../ob-skeptical-review/credits.md), if the required first reader did not review the final tree, run a fresh first round on it after resolving the prior findings. For that skip record the debt and require independent evidence checks by the gating seat for all items lacking final reader coverage. Never claim skipped work passed. Keep the original checked target through rebuttals. Start fresh after a rebase or any edit after clearance, including CI fixes and send-backs. Refresh affected evidence and approvals.
5. For private omnibus, add only the required `State:` and `Gate:` verdict and applicable `Look at:` and `Run:` lines after review. Amend only an unpublished final commit (same parents and otherwise unchanged message). For an already pushed head append a verdict-only empty commit with that head as sole parent. Never rewrite a checkpoint for metadata. Verify both full SHAs, identical trees, parents and messages with `git show -s --format='%H %T %P %B' <sha>` for each. Record the pair and bind handoff to the final SHA. Repeat applicable gates and approvals there. Any other change needs fresh review.

## Same-head corrections

After a successful re-handoff on the same SHA following a send-back, the caller must also run `ob send <team> sentinel --body-file <file> --from <caller-id>` with the row, SHA, new handoff time and corrected evidence location. Automatic notices can be deduplicated by SHA. If the sentinel itself stamped it, verify the latest record directly instead. Never make a commit just to trigger delivery.

## Verify before handoff and merge

Read the current row's §1 saved report before handoff and the matching Decisions entry afterward. For private omnibus use the PR sections or the saved report during an outage. Match the ticket requirements and exclusions against the reviewed version. Check the recorded run, exact revision, evidence for every item, resolution of every finding and any explicit credit exception. Require a verified chain for a verdict amend. In the build checkout at handoff require clean status and HEAD equal to the recorded final SHA. Compare the fetched PR head with that SHA and the live PR head, including after a wait. For an authorized PR-less path use the verified candidate commit. Reject a different target branch. Apply [target checks](../ob-land/SKILL.md) on the latest target. Target movement alone does not invalidate a pass.

The gating seat must verify referred proof and compare required rendered states with the approved views before merge. Reuse a current independent visual comparison covering those states. Record who checked what, on which revision, and any difference. Missing access or evidence stays open. Apply existing explicit Done item waivers only to the named items. Owner handoff never substitutes for review. Stop on a mismatch or open finding. Return missing work to the builder. For a conflict on a handed-off build the gating seat must work in the assigned builder checkout under both gating holds. Before rebasing require a clean assigned branch with HEAD matching the freshly fetched and saved remote branch SHA. Stop on mismatch. Resolve, gate and publish there under the explicit force lease in ob-land step 3. Confirm local HEAD and fetched remote match the resolved SHA. Send back with the resolved SHA, release both gating holds and require a fresh builder review and handoff before landing. Pin the merge to the verified final SHA.
