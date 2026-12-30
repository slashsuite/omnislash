---
name: ob-acceptance-review
description: Check a completed build against owner intent through independent review. Verify the evidence at handoff and before merge.
---

# Acceptance review

Use for ordinary builds, including `needs-human`. Keep [spike claims](../ob-skeptical-review/claims.md), [blind trials](../ob-skeptical-review/blind.md) and [ticketless planning](../ob-land/planning.md) on their own paths. A permitted measurement with no new commit uses the unchanged HEAD and independent verification of its method and results by the gating seat instead of a diff review. Never fabricate a review run for it.

## Builder before publication

1. Compare the current ticket with the launch and approved requirements. Stop for the architect on changed intent, scope, exclusions or proof requirements. Reconcile the design and repeat readiness before resuming changed work. In the [existing report](../ob-spinoff/SKILL.md) map every Done when item in order to the implementation, command or capture, actual result and what it proves. Include regressions and visible states. Separate post-deploy checks. Keep the report private under the existing omnibus exception.
2. Commit the complete change. Gate it. Record full HEAD, tree, checked target ref and SHA and merge base for each round under `## Skeptical review`. Check before and after each run in the assigned checkout. Stop on command failure, dirty output, missing files or movement.

   ```bash
   git status --porcelain --untracked-files=all
   git rev-parse HEAD 'HEAD^{tree}' "${checked_target_sha:?}^{commit}"
   git merge-base HEAD "$checked_target_sha"
   ```

3. Run [skeptical review](../ob-skeptical-review/SKILL.md) once as the independent code and acceptance review. Use its driver, reader selection, escalation, failure and credit rules throughout. Record run IDs and reader results. Check the saved briefs contain the current ticket requirements and complete diff. Read the criterion lines yourself. Require independent coverage of every item on the final revision. For any item missing or unchecked across the successful readers, identify the exact proof for independent verification by the gating seat before merge. A blank or incomplete code review cannot pass as an evidence referral. Resolve contradictions as findings even if another reader passed the item. Never treat a score as acceptance.
4. Fix or rebut each finding through the driver's answer rounds. Re-gate fixes first. Require explicit confirmation from the originating reader for each answer. If a reply rejects or omits an answer without a finding the driver can route, stop and escalate the unresolved item. Preserve the history. If the required first reader did not review the final tree, run a fresh first round on it after resolving the prior findings. Keep the original checked target through rebuttals. Start fresh after a rebase or any edit after clearance, including CI fixes and send-backs. Refresh affected evidence and approvals.
5. Only for private omnibus, a final verdict-only amend may follow review. Record both SHAs and verify identical tree and parents (`git show -s --format='%T %P' <sha>` for each) and only the required footer change in the messages. Bind the handoff to the amended SHA and repeat applicable gates and approvals there. Any other rewrite needs fresh review.

## Verify before handoff and merge

Read the current row's report (Decisions after handoff, private omnibus PR sections or saved report during an outage). Match the ticket requirements and exclusions against the reviewed version. Check the recorded run, exact revision, evidence for every item, resolution of every finding and any explicit credit exception. Require a verified chain for a verdict amend. In the build checkout at handoff require clean status and HEAD equal to the recorded final SHA. Compare the fetched PR head with that SHA and the live PR head, including after a wait. For an authorized PR-less path use the verified candidate commit. Reject a different target branch. Apply [target checks](../ob-land/SKILL.md) on the latest target. Target movement alone does not invalidate a pass.

The gating seat must verify referred proof and compare required rendered states with the approved views before merge. Reuse a current independent visual comparison covering those states. Record who checked what, on which revision, and any difference. Missing access or evidence stays open. Apply existing explicit Done item waivers only to the named items. Owner handoff never substitutes for review. Stop on a mismatch or open finding. Return missing work to the builder. After a conflict the gating seat resolves and gates the new head, then obtains fresh independent review and updated evidence from the builder via send-back before landing. Pin the merge to the verified final SHA.
