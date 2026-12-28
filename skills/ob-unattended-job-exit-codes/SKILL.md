---
name: ob-unattended-job-exit-codes
description: The exit-code contract for an unattended job (a cron or Hermes doctor, a systemd timer, a periodic health check or watcher), so a non-zero exit means the JOB is broken, never that the thing it watches is. Use when writing, changing or reviewing such a job, when a scheduled check reports "failed" on a quiet healthy run, or when an alert is advanced before it was delivered.
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# Unattended job exit codes

An unattended job has two answers: what it found (the monitored thing's health) and whether it did its job (reached a verdict and delivered what it owed). The exit code carries the second one. Whoever runs the job (Hermes, systemd, cron) treats non-zero as "this job is broken", and Hermes files each one as an incident, so a job that exits 1 while working correctly fills that surface until nobody reads it. That happened with a token health check: every quiet "still dead, already alerted" hour was filed as a failed job.

## The contract

- **0**: a verdict was reached and every notice it owed was delivered, or none was owed, or the throttle says it was already told. Healthy, broken-and-told, broken-and-quiet and recovered are all 0.
- **non-zero**: the job could not do its job. Either no verdict (a probe unreachable, output unparsable or missing the expected field), or an owed notice that was not delivered (no token, the notifier refused it, a non-2xx). Print the reason on the line before the exit.

**The one exception: the exit is the delivery channel.** When nothing else carries the alert and the runner turns a failed exit into the notice (a systemd unit with `OnFailure=<your job-failed unit>@%n.service`, which files the ticket), an unhealthy verdict exits non-zero on purpose. Say so in the script header.

**An on-demand check is a different kind of command.** A script a person or a pipeline runs to ask "is it fine?" (a backup status script, a cache check, a `--guard` flag) has the verdict as its exit: 0 fine, 1 not fine, 2 could not read. It is not a watcher, so the contract above does not apply to it.

## Building one

1. **Enumerate the outcomes first**: healthy, broken and newly told, broken and throttled, recovered, no verdict, and each owed notice that cannot be delivered. Give each its exit code before writing code.
2. **Record a delivered notice, never an observation.** The throttle or broken flag is written only after a 2xx, so an undelivered notice is retried next tick, and that flag is cleared only after the recovery notice went out. Read the status code: `curl` exits 0 on a 4xx or 5xx unless asked otherwise. Jobs that notify the same way share one latch library, whose "broken" and "recovered" functions print the reason and return 1 when an owed notice did not go out, so the caller can `exit $?`.
3. **Read a verdict by shape, not truthiness.** A parseable reply that lacks the field (`ok` missing, no component lines) is no verdict, not "dead". Guessing "dead" pushes the wrong fix.
4. **Pin it in a hermetic test over the real script**: temp `HOME`, a stand-in CLI and a fake notifier on the script's own `PATH`, no network. Assert the exit code and the state files for every outcome in step 1.
5. **Write the contract where the next reader lands**: one line in the script header and the job's README (`the exit reports the job, not the service; the quiet hour is 0 by design`), or someone will "fix" the quiet 0 back.
6. **Know how the job reaches its host.** A job whose scripts folder is a symlink into the deployed checkout is updated by the deploy after the merge. A job copied onto its host by hand does not follow the deploy: copy it again after the merge, or the cron keeps the old codes. Your hosts are in the `ob-infra` skill.

## Reviewing one

For a small cron or timer change, read the ticket and the full diff, then trace each outcome through the script: how the verdict is got, what it sends, what state it writes, what it prints and the exit code. Report only a real gap against the contract (an observation recorded as a delivery, a quiet verdict exiting non-zero, an undelivered notice exiting 0, malformed input read as a verdict) or clear overbuilding. Otherwise say `ok`.
