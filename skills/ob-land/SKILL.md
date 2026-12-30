---
name: ob-land
description: Resolve in-progress merge or rebase conflicts. Gate and land a ticket, chart, skill change or accepted spike report. Builders open PRs and hand off. The gating seat verifies, squash-merges, deploys and closes.
---

Follow [team and communication rules](../ob-cli/team.md).

# ob-land

For an existing merge or rebase in progress, start with [conflict resolution](conflicts.md). Apply only the relevant checkout and authorization rules. Resolving a conflict grants no permission to publish.

Builders follow 1–3 and 4a. Never merge, deploy or close as builder. The team sentinel handles 1–3, 4b and 5 except the architect handles its own charts, skill PRs and accepted spike reports. Require GitHub squash through a PR. Never add AI attribution or co-author trailers. No direct main pushes outside [outage rules](outage.md). If GitHub fails, stop and check that procedure. Only the authorized gating role on a proven main target may use it.

Before any OmniSlash main merge or outage push including outage recovery, verify backup before migrations, recovery access and approval of cost or account changes. Successful push CI may deploy automatically. Record and hold unsafe changes.

**A chart or `docs(skill)` PR** requires the architect's [planning and skill procedure](planning.md) before step 1. No ticket, row, leases or verdict apply. Keep the skill review, exact-head checks and rollout.

**A spike's report PR.** Enforce `ob-spinoff` [report scope](../ob-spinoff/spike.md) every revision. Unrelated edits fail the gate. The row stays building without a verdict. Send reviewed answers directly to the architect. Forward legacy sentinel-only answers to the architect once. Release holds and wait for explicit lead acceptance of the current answer even without a PR or tags. Follow `ob-architect` for feedback or drop. After acceptance and clearing both review tags:

- Step 1: Skip the missing-verdict and ops-only checks. Respect live holds. On `ob issue landed` verify the accepted merge SHA and resume the full step 5 including deployment. Never reconcile a spike.
- Step 2: acquire only the two [holds](holds.md) as `architect-<team>`. No handoff or phase stamp.
- Step 3: check target, applicable local checks and guard with row base SHA. No build verdict or skill review. Use the guarded subject from step 4b.
- Step 4b: Require green exact-head CI and answers to all Questions. Before merging or closing recheck acceptance against the latest handoff timestamp, row, parent findings and PR head SHA. Restore `for-owner needs-owner` for a pending reviewed answer lacking matching approval. On feedback or a changed head, never reuse approval. For conflicts, red gates or changed heads run `ob tag <spike> for-owner` with needs-owner absent, invalidate acceptance via `ob note` naming handoff and head, cancel merge, release holds and send to the same builder via `t3_thread_send` for fixes, push, green CI, claims review and fresh lead acceptance. Known flakes follow 4b with holds released. Guard and merge only the accepted SHA with unchanged PR body, no approval or verdict line.
- Step 5: follow §5 on first run and recovery. Verify deployment of the merged SHA when required, prove ancestry for a newer tip and confirm success. Record outcome and URL via `ob note`, release both holds, recheck acceptance and notify the lead. Run `ob close <spike>` only on explicit instruction naming it, then clean up per `ob-architect`.

Apply the following steps for your role, subject to the exceptions above.

## 1. Refuse

For build PR creation and landing require `landable` (legacy `ready`) or `needs-human` with explicit lead handoff before merge. Read private omnibus final commit and PR `State:`, elsewhere `ob spinoff show` or `gateable`. Never infer approval from T3 run state. No PR for missing, blocked or partial verdicts. Respect an inherited architect hold. Stop on a conflicting live hold or an ops-only rebuild. Never force a lease.

- **`ob issue landed <n>` hits.** For a merged OmniSlash build with an open ticket, the builder stops and alerts the gating seat. Only the gating seat resumes at step 5 under both step 2 holds and reconciles only after verification and closure. For other cases mark the row landed (`ob spinoff reconcile`). Do not open a second PR.

## 2. Hold

Builders maintain registration holds with `ob agent heartbeat <branch>` through handoff. The gating seat alone acquires both holds. Before gating, merging or cleanup on ticketed work follow [hold acquisition and recovery](holds.md). Maintain both holds and stop on conflicts.

## 3. Check the target and gate the head

Fetch the target branch before each comparison. Before the first push, later pushes, visual upload, PR creation, handoff and immediately before landing, check the exact head against the refreshed target. Before a PR exists use the intended base (default main). For an open PR read `gh pr view <n> --json baseRefName,headRefOid,mergeable` afresh. Use its baseRefName and verify the pushed SHA for handoff and landing. For a pending push test local HEAD. From the OmniSlash checkout run

```
bun platform/cli-coord/src/land-guard.ts --repo <checkout> --target <base> --head <sha> --merge-only
```

- Clean three-way merge (exit 0) means keep the head. Lag, shared paths, imports, dependencies and predicted overlap are advisory. Never schedule rebases, merge the target in, force-push or request another visual, local gate, review or CI run solely because the target moved. Reuse valid passes for this SHA and inputs. Verify required approvals and checks. Missing, stale, invalidated or failing evidence still needs attention.
- Only a reported merge conflict warrants `git rebase <checked-target-sha>`. Resolve by hand with [conflict resolution](conflicts.md). After handoff the gating seat owns conflict resolution except for spike reports. Before handoff the builder resolves build conflicts and repeats §3 of `ob-spinoff`, including fresh review, without a send-back. Only for handed-off build rows follow the [assigned checkout and send-back rules](../ob-acceptance-review/SKILL.md#verify-before-handoff-and-merge) before starting the rebase. For a spike report, never rebase in the gating seat. Follow the report send-back in step 4b above to restore the hold and invalidate acceptance before the original builder resolves the conflict. Record the remote branch SHA before rewriting and use an explicit force lease only for a rewritten published branch. Validate every changed head with fresh applicable checks, visuals, reviews and approvals.
- Stop and diagnose missing refs, failed reads, unknown mergeability or conflicting answers for the same commits. Refresh and retry the comparison, never rebase on uncertainty. At landing require GitHub MERGEABLE and repeat the full guard on the verified SHA. If either ref moves, refresh the comparison before merging.

Never reconstruct the tree via soft reset, commit-tree or whole-branch checkout. Before rewriting, save the published SHA. Compare series with `git range-diff`. Push rewrites only with `git push --force-with-lease=<branch>:<saved-sha>`. On rejection fetch and reassess.

Architect and Sentinel [delegate long checks asynchronously](../ob-cli/team.md#keep-role-inboxes-moving). Keep the gate open until the result and revision are verified. Record local and visual passes with SHA and inputs. Verify existing evidence and run outstanding checks. A green exact-head `gate` supplies typecheck and tests. Use feedback tests while developing. Do not require duplicate local typecheck or tests just because the PR is not open yet. If CI is unavailable, stale or red at verification, run the local gate: `taskslash moon :typecheck :test` when `taskslash status --json` succeeds (try PATH then `~/.cargo/bin/taskslash`), otherwise `ob gate run`. Check affected projects and compare failing test names against the target. Local results never override failing required CI. Accept matching cache hits unless suspect.

- **Local-only checks, verify on the current head and run if owed (CI does not run them):**
  - App change: `bunx moon run <app>:build`.
  - CLI db/store (`apps/cli/src/db/**`, the store, or `platform/cli-db`): `bunx moon run cli-db:test` **twice**, the second with `--force` (otherwise it is a cache hit). CI runs it once; the second run is the flake check.
  - The CLI docs surface matches (`ob --help` + `apps/cli/docs/`); the migration fingerprint moved only additively; verify the applicable step 1 verdict before merge.
  - Visual gates, where the repo has one (the repo's `AGENTS.md`).

On failures follow [test and flake handling](../ob-spinoff/test-failures.md). Never rerun past a failure. Report flakes to the architect for `flake` priority.

Run the full guard before opening and landing. Use the verified branch ref (fetched remote at landing), row `base_sha` and actual squash subject, omitting the PR suffix before creation. Follow the exceptions above for ticketless work.

```
bun platform/cli-coord/src/land-guard.ts --repo <checkout> --target <base> --head <verified-sha> --branch <branch> --base <row base_sha> \
  --subject "<subject>"
```

Require exit 0. Stop on refusal (1) or unknown (2). Reserve `--allow-revert <sha>` for intentional reverts.

## 4a. Builder: push, open, hand off, stop

Use the publication rules in `ob-spinoff` §2 and §4c for checkpoint pushes, title, body, privacy and T3 linkage. Push only if needed. Verify the intended base and head, then run `gh pr create --base <base> --head <branch> --title "<title>" --body-file <file>`. Return to `ob-spinoff` §4d for exact-head CI, visual obligations, lead approval if needed, tier fit and handoff. Stop with the PR URL.

## 4b. Gating seat: gate, wait, merge

Before merging, read [merge checks](merge.md) beside this skill. Apply the exceptions above. Confirm scope, evidence, exact head CI, required visual clearance, production readiness and the squash guard. Hold failures. Verify the merge result before step 5.

## 5. Gating seat: deploy and close

After merge or on recovery, read [deployment and closure](deploy.md) beside this skill. Verify push CI and the deployment branch rule before closure. When deployment is required, also verify the served revision and required smoke evidence. If blocked, record the merged SHA, missing proof and resume trigger, release holds under their holder and keep the ticket open.
