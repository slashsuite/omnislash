# Check independent client parity

Run from the standalone checkout with its locked dependencies already installed,
Bash, Git and the Bun version in `.bun-version`. The donor checkout should be
absent. No sign-in, network service or scheduler access is needed.

```bash
bun test platform/cli-core/test/client-parity.test.ts \
  platform/cli-core/test/client-roles.test.ts \
  platform/cli-coord/test/daemon-linux-664.test.ts
```

## What a pass establishes

The parity test installs the launcher in a disposable home. Its child processes
start there with an empty API value, both discovery files redirected to absent
paths, local SQLite and a missing T3 credential. It reads the demo project's
rules and checks the separate verification guide. A dangling donor link must
fail the physical target check. After saving it, the test installs public skills
and checks their targets across all three providers.

The launcher runs in a scratch Git repository. A temporary Bun wrapper preloads
fake T3 and records the actual CLI entry point and calls. Sending one message
to the sample team's architect opens one run. Its initial brief contains the
message, so a second send would duplicate delivery. The hello fixture stands
in for an optional site plugin. Removing the registry makes its command unknown
and leaves both core jobs usable.

Production daemon installation writes files under the scratch home. The stub
records user manager calls and reconstructs active jobs from enabled names.
The test reads both commands from the saved files, executes them through the
launcher with the isolated environment, then checks a second install for
duplicates. It uninstalls, restores the previous schedule and registration
and restores the original dangling link. Cleanup removes the scratch home
even on failure. Each command gets a fresh fake T3. This checks persisted
schedule definitions and command routing, not a persistent T3 session,
native manager parsing, manager PATH resolution or boot.

The companion roles test covers repeat fixes, provider policy, registry
preservation and a conflicting personal file. The daemon suite separately
checks service environment rendering, status, retired job removal and rejection
of unsupported platforms.

## Mandatory before rehearsal

Check one independent Linux desktop and one Mac separately. Use the installed
user's session and respect machine holds. The following inspection is read-only.
Keep paths, logs, prompts, private project names and account details on the
host. Record only the OS version, public revision, timestamps and pass or fail
for each check in the private rehearsal record.

1. Compare `command -v ob` and `cat "$HOME/.local/bin/ob"` with the selected
   checkout and independent rules directory. Check the provider targets and
   policy using the inventory in [roles](roles.md). Inspect any configured
   plugin registry locally. Reject stale donor paths in the launcher, links,
   registry, rules overrides or job environments. Verify Bun is executable
   on the recorded manager PATH.
2. Have the site operator compare the private rules and verification guide with
   their approved copies. Inspect existing evidence of an authorized role
   delivery in the intended local T3 project and any required site command.
   Check for one thread with the expected message and no second delivery.
   Without evidence, leave the check pending for a separately authorized
   private exercise. Do not send messages or start jobs during inspection.
3. Inspect the matching manager below. Expect exactly one registration per
   job, with the absolute user launcher followed by `role tick` every 900
   seconds and `t3 settle-sweep` every 1800 seconds. Check for old labels,
   competing jobs and failures. Save the prior files, link targets and
   enabled and loaded states privately before any separately approved change.
4. Repeat after an operator-approved real reboot and GUI login. Confirm the
   boot time changed, both registrations returned without reinstalling, and
   each job completed successfully after login. Allow a full 30-minute cycle
   plus scheduling delay. Compare timestamps for duplicate executions.
   Missing evidence on either host blocks rehearsal.

### Linux

```bash
uptime -s
systemctl --user list-timers --all
for job in role-tick settle-sweep; do
  unit="omnislash-$job"
  systemctl --user cat "$unit.timer" "$unit.service"
  systemctl --user is-enabled "$unit.timer"
  systemctl --user is-active "$unit.timer"
  journalctl --user -b -u "$unit.service" --no-pager
done
```

### macOS

```bash
sysctl kern.boottime
launchctl list | grep omnislash
launchctl print-disabled "gui/$(id -u)"
for job in role-tick settle-sweep; do
  label="com.omnislash.$job"
  plutil -p "$HOME/Library/LaunchAgents/$label.plist"
  launchctl print "gui/$(id -u)/$label"
done
```

Record each label’s override as enabled, disabled or absent. The `-w` flag
persists an override even when the job is unloaded.
Compare the run count, last exit status and output logs named in each plist.
An idle interval job can be healthy between runs.

## Rollback verification

Inspection changes nothing. If a separately authorized installation fails,
stop rehearsal. Have the operator retire only the newly introduced registrations,
restore the saved unit pairs or plists and their previous enabled and loaded
states, and follow the [skill rollback](roles.md#roll-back) and
[launcher rollback](README.md#change-or-remove-the-launcher). Restore any
changed plugin registry from the saved copy after checking for intervening
edits. Repeat the read-only inventory against the baseline, including previously
disabled jobs and dangling links. On macOS, repeat
`launchctl print-disabled "gui/$(id -u)"` and compare both labels with the
saved overrides, including any that were absent. Escalate any mismatch
before retrying.
