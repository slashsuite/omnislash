# Deployment manager exit evidence

This bundle is inactive. The deploy installer leaves it alone. It requires
systemd 251 or newer for the five `MONITOR_*` fields and a dedicated handler
instance for the deployment unit. The drop-in appends both triggers, preserving
the existing failure and recovery handlers.

The collector accepts only `omnislash-deploy.service`, a nonzero lowercase
32-digit hex monitored invocation ID, and normal exits with these exact pairs.

| Service result | Numeric exit status | Meaning |
| --- | --- | --- |
| success | 0 | Normal zero exit |
| success | 3 | Refusal, accepted by SuccessExitStatus |
| exit-code | 1 | Failure |

The private state directory contains one immutable-by-convention
`<invocationId>.json` per captured invocation. Version 1 contains only
`version`, `unit`, `invocationId`, `serviceResult`, `exitCode` (exited),
`exitStatus` (integer) and `recordedAt` (UTC capture time to seconds).
The collector's own invocation and the latest unit state are irrelevant.
Notifications can coalesce or go missing. A missing, invalid or conflicting
record leaves the deployment unresolved. Even a zero exit proves no deployment
success. Reconciliation separately requires the matching accepted push
reservation, claim, receipt and post-sync journal evidence.

## Durability boundary

Publication links a synced anonymous file without replacement and then syncs
the directory. A visible file can survive a failed directory sync. **Before
consumption**, securely reopen the private directory and single-link regular
file, verify ownership, modes, exact schema and invocation binding, then
successfully fsync that same file and directory. Fail closed on any error.
An identical notification also revalidates and re-syncs the original record,
preserving its timestamp. A conflict fails and leaves the first record intact.

## Before activation

Run `bun test platform/cli-core/test/deploy-manager-exit.test.ts` on Linux.
It stages the template and a deployment drop-in for offline systemd verification
and exercises the collector with synthetic data. No daemon is needed.

Separately, an operator must verify the target manager version, isolated
Python launch from the root-controlled path in the template, DynamicUser
state ownership and permissions, and filesystem support for O_TMPFILE,
linking via /proc/self/fd and directory fsync. Verify the effective sandbox,
both existing handlers and actual monitor delivery for all three exits and
rapid successive invocations in staging before enabling anything. Installation,
activation and live verification are separate work.
