---
name: ob-good-night
description: End the owner's working day. Stops every builder after a checkpoint, tells every architect, sentinel and muse to stop, pauses their scheduled watchdogs, and locks work until 07:00 so the owner goes to sleep. The opposite of ob-going-to-bed, which keeps working overnight. Triggers on "good night", "goodnight", "shut it all down for the night", "I'm done for the day", /ob-good-night. Also read by any agent that finds the lock on.
---

# ob-good-night

Unlike going to bed, good night works no tickets. It shuts down all the architects and everything else for the day, and it stops the owner from doing more work until the next morning around 07:00, so they get more sleep.

The owner chose a hard lock, and asked to be called out when a request made during the lock is not urgent.

This skill runs no tickets, lands nothing and dispatches nothing. Use `ob-going-to-bed` for a night of work; use this one for a night of sleep.

## The lock

The lock ends at 07:00 local time on the next morning.

The lock lives in ob, so every machine and every agent reads the same one. Start it with `ob night start` (the next 07:00; `--until <HH:MM>` for another time). It ends on its own at that time. While it is on, ob refuses `close`, `deploy run`, `spinoff drain`, `spinoff queue <ref>` and `spinoff <ref>`, `ob status` and `ob next` open with the lock's line, the land guard refuses to land, and `ob role tick` starts and sends nothing. Reads, `ob add` and `ob night` still run. `ob night start` also writes `~/.cache/ob-good-night` for older readers; never write or delete that file by hand.

## Saying good night (the thread the owner says it in)

Do every step without asking the owner anything. They are going to sleep.

1. **Find what is running.** `ob t3 team list` names the teams, and `ob role status <team>` for each gives its open architect, sentinel and muse runs and their threads. `ob spinoff list --status building` for builder threads. The scheduled tasks come from `ob night start` in step 6, which lists every enabled one due before the lock ends.
2. **Builders: checkpoint, then stop.** Send each running builder thread (`t3_thread_send`, mode `steer`): "Good night (ob-good-night). Stop now: commit your work in progress on your branch as `chore(<ref>): wip checkpoint` with `State: partial`, write `ob note <ref>` saying where you are and what is next, push the branch, open no PR, then end your turn. Start nothing else until 07:00." Give them 10 minutes. Then `t3_thread_interrupt` any builder still running, and say which in the table.
3. **Role runs: stop.** `ob t3 night` queues the good-night note to every active thread but your own (once per thread on a re-run; it needs the lock on, so run it after step 6 if the lock is not on yet). For a role run that needs the fuller wording, send its thread (`t3_thread_send`, mode `queue`; not `ob send`, which starts a run where none is open): "Good night until 07:00 (ob-good-night). Dispatch, gate, merge and deploy nothing. Answer any message with: Good night is on until 07:00. Go to sleep." Do not end them: `ob role tick` may still end an idle one, and the first message in the morning starts a new run.
4. **Pause the scheduled tasks.** Every task `ob night start` lists (the enabled ones due before the lock ends; it pauses none itself) is set `enabled: false` with `schedule_task` (`scheduledTaskId`, `enabled: false`). Keep a list of their ids. Leave tasks that first run at or after 07:00 alone, and leave one-off reminders for later days alone.
5. **The morning wake.** One `schedule_task`, `type: once`, `runAt` the lock's end, `bindToCurrentThread: false`, titled `Good morning: lift good night`, whose prompt re-enables exactly the paused task ids (listed in the prompt) and tells each role thread "Good night is over; carry on." It sends the owner nothing: `ob-good-morning` is theirs to run.
6. **Lock.** `ob night start` (above).
7. **Say it, then stop.** One short table: builders checkpointed or interrupted, role threads told, tasks paused, the lock's end. Then one line: "Good night. Everything is stopped until 07:00." End the turn.

## While the lock is on (every agent, every thread)

Check the lock at the start of every turn that would do work: `ob night status`. Exit 0 means it is on: stop. Exit 1 means it is off: go on. Any other exit means the lock could not be read: say so in one line and go on.

- **Locked:** do no work. Reply only: "Good night is on until 07:00. Go to sleep." Capturing a thought is allowed: `ob add` it, say it is saved for the morning, and stop.
- **The owner says it is urgent:** judge it honestly before you agree. Urgent means something is broken for real people right now, data is at risk, a security problem, or a hard deadline before 07:00. A bug, an idea, a refactor, a ticket the owner is curious about, or "it will only take a minute" is not urgent: say so plainly ("That is not urgent. It will still be there at 7. Go to sleep.") and do nothing. The owner asked to be called out.
- **It is urgent:** end the lock for that one thing with `ob night end --urgent "<why>" --project <project>`, which records the why on that project's Decisions trail. Do only that, then lock again with `ob night start` (the same end time) and say good night again. There is no other way past the lock.
- A builder or scheduled run that wakes during the lock ends its turn at once without doing anything.

## Rules

- No questions to the owner at good night: the decisions are made here. Every message follows the house rules: no em or en dashes.
- Nothing is merged, deployed, closed or sent externally after good night.
- Do not settle, end or delete any thread or run: the morning picks up where the night stopped.
