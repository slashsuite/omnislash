## 5. Gating seat: deploy and close

The gating seat owns this step. [Keep the role inbox moving](../ob-cli/team.md#keep-role-inboxes-moving). Delegate prolonged post-merge CI and rollout observation to a bounded read-only background worker. Have it return the observed tip, run and attempt, deployment and smoke evidence or blocker. The role verifies that evidence on wake. Keep required lease renewals with the holder. If renewal cannot be maintained, use the blocked rollout procedure below before yielding and reacquire holds before resuming. Apply the exceptions in SKILL.md for ticketless changes and spike reports.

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
3. Have the observer check `ob deploy status --json` every minute while pending, returning on success, failure, tip change or ten minutes without progress. Never loop in the role thread. Require target `omnislash`, exact tip SHA, result `ok` and `smoke.verified: true` since the latest attempt. Check that `curl -fsS "$DASHBOARD_ORIGIN/"` succeeds using the trusted production dashboard origin from the installed job’s OMNISLASH_DEPLOY_ORIGIN and its single `build-commit` meta value equals the full SHA. Refresh main on each pending poll (including CI) and immediately before success. Repeat from 1 on movement or stale-pin refusal.
4. On failure, unavailable evidence or ten minutes without progress inspect listener and deploy journals and durable intent. Allow active jobs to finish. Pending CI, rate limits, explicit busy and DNS or connect failures await later polls. Treat timeouts, lost replies and unexpected responses as uncertain. Never replay an uncertain start. Retry transient evidence reads first. For an unserved consumed attempt or confirmed missing jobs in a completed attempt, resolve the cause and rerun all jobs on the push run. For a served tip with invalid deployment or smoke evidence, diagnose both separately, report the failed step and correct the cause before manual recovery.
5. **Manual fallback only.** Have the operator confirm deployment is permitted, record timer state, ensure the timer is absent or inactive and wait for the listener to finish. Hold the exclusive listener lock through intent and request checks, reservation and dispatch as documented below. For an unserved consumed attempt require a new qualifying green attempt. Confirm no pending or active request and that fresh evidence is still needed. After check 1 and before any manual dispatch, persist the attempt as described in `ops/deploy/README.md` so timer restoration cannot replay it. Recheck main and dispatch only the reserved SHA (restart qualification and reservation on movement). Run `ob deploy run --sha <full-current-tip>` (OmniSlash only). If the API is down the last resort is `ob deploy run --ssh --sha <full-current-tip>`, which writes the pin before starting the unit. After a lost reply check status, journals and request state. Reuse a manual reservation only under the same lock after proven nonacceptance with no outstanding request and a still unserved tip or missing fresh smoke. Repeat verification. Once safe the operator restores any previously active timer or hands off why it remains stopped. See `ops/deploy/README.md`.

Append squash and served SHAs, ancestry if different, push CI, result, smoke and dashboard evidence to the closing note below, spike note or ticketless report. When investigation shows progress needs external intervention or prolonged cooldown, stop polling. Record the blocker, resume trigger, merged but unverified SHA and outstanding checks, leave the ticket open, release held leases under their holder and resume step 5 under renewed holds after recovery.

**Other projects.** The thread that gated and merged the PR runs the repo-specific deploy its `repos/<project>/AGENTS.md` names before `ob close`.

**For other projects, production is the gating thread's call, not the lead's.** A ticket or rule that says only the lead deploys a site or service does not hold: the gating thread decides whether a merged change goes to production, initiates the authorized deploy through the repo’s supported asynchronous path, delegates prolonged smoke checks and reads the live result. Deploy when the change is merged, gated and safe to show; hold it, and say why on the ticket, when it is not (a half-built feature, a data migration that needs a backup first). Asking the lead whether to deploy is not needed; a cost or account change (a plan upgrade, a new paid service) still is.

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

**That note is the sign-off.** On a team ticket, the sentinel also saves each verified checkbox on the ticket as described in `ob-sentinel`. Before closure reread the ticket and confirm the saved marks match the evidence, including any deployment items. The note names what you checked yourself, what you took on the builder's evidence, anything waived and why, and whose yes each taste item got.

After closure verify the build row and its threads have settled. A queued readying note can arrive late. Check `ob spinoff show <row>` and `ob spinoff gateable` before acting. Skip an already merged and closed item.

Report the PR URL and the merge SHA.

Apply the deployment branch exception above first. For deployments, OmniSlash main passes step 5 for the squash or a verified descendant (elsewhere the squash SHA is deployed and recorded `ok` on the deployment branch), build ticket closed if applicable, leases
released under the same holder (a chart or `docs(skill)` PR has no item to close and no leases to release), the PR URL reported.
