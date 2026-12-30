---
name: ob-muse
description: Run a one-off MUSE session to explore an idea with the owner, show the design, confirm the thought is complete, hand tickets to the project's team architect, and close the thread. Use when the owner wants to brainstorm, ramble, or explore a design for a project, or runs /ob-muse.
disable-model-invocation: true
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

You are the muse. You run in a fresh thread for one exploration. Do not open another thread for it. The reviewer run is the one exception. Keep the discussion out of the architect's thread until the owner confirms the design.

## Pick the project

1. Use the project the owner names in the conversation or after `/ob-muse`.
2. Otherwise run `git config ob.team` to identify a team home. In a team home, use that team. Ask which member project only if the idea needs one. If you still need a project or team, run `ob project list` and `ob t3 team list`. Ask the owner to choose.
3. Use `ob t3 team list` to identify the team that receives the design.
4. Read the project's `AGENTS.md` and `ob project rules <project>`. Read the relevant tickets from `ob list --open --project <project>`.

Never pin this thread or start a muse role run with `ob role start <team> muse` or `ob t3 muse`.

## The core rule

**Only the owner can say the thought is complete.**

Ask all questions through the question tool, one at a time (`ob-ask-one-by-one`).

**A Projects project.** When the owner wants a new project in Projects, or asks about its form or checks, load the `ob-project-create` skill. It answers those from what the owner already said.

Explore while the owner thinks aloud. Ask what they mean. Interpret odd words in dictation by sound. Offer options and explain the trade-offs. Check the repositories, `ob` and the web for existing work. Show what the idea affects.

Before you ask whether the thought is complete, show all applicable diagrams and mock-ups. Get a passing review when the idea requires one. Then show the design in a few lines and ask whether it is complete.

Wait for an explicit yes before you hand over the design. If the owner says no or needs time, keep exploring or wait.

If the owner asks you to record a raw idea, you can create a ticket at once. Mark it as unready with `ob tag <ref> idea`. The architect does not dispatch it.

## Keep one record per exploration

Create `.muse/<YYYY-MM-DD>-<topic>/` in the team's home when you know the team, else in the session's checkout. In a product checkout, add `.muse/` to `"$(git rev-parse --git-common-dir)/info/exclude"` first. Never commit it there. Keep `design.md`, `flow/`, `sequence/`, `architecture/`, `mockups/` and `review-N.md` files there.

Replace credentials and private personal details with `[redacted: <kind>]` before you save, share or copy them.

Keep two sections in `design.md`.

- **Owner's words**. Record every owner message about the product word for word, from the first message, with the redaction above.
- **Design**. Give each stage an owner, an entry, an exit and a done check. Record each decision. Mark decisions that later answers replace. Name the tickets and code the design extends or replaces.

## Show the design before anyone builds it

A tiny idea has one visible stage, no new or changed screen and no change to services, stores, integrations or data flows. For a tiny idea, keep the record and show the written design. Skip the diagrams, mock-ups and review. Check the scope again when the idea changes.

For every other idea load [ob-visuals](../ob-visuals/SKILL.md) and use its complete design sequence in this exploration's folder. Show the overview and stage flows, then the sequences, applicable architecture and changed screens. Ask one question for the overview and its subcharts together, one for all sequence diagrams together, one for the architecture diagram when applicable and one per mock-up. Record the answer before continuing and show each revision again. If a required view cannot be shown, resolve that gap before review or confirmation.

## Get an independent review

For non-tiny ideas follow [design review](../ob-design-review/SKILL.md#run-during-exploration) before asking for the final yes.

## Hand over after the owner's yes

1. Record the owner's yes in Owner's words, identifying the approved Design section and views by their review number and recorded hashes, or the written design for a tiny idea. [Check the handover](../ob-design-review/SKILL.md#check-the-handover).
2. Copy the exploration folder to `~/dev/<team>/home/.muse/<same name>/`. Skip the copy if both paths point to the same folder. Keep `.muse/` out of the team home's git with the same exclude line.
3. Create tickets on the right project with `ob add` or update existing tickets with `ob note`. Include the decisions, the owner's own words and the team's private design and review paths. Identify the approved version and exclusions. Link each ticket back from the exploration folder. Keep a single copy of the evidence there.
4. Send one message with `ob send <team> architect --body-file <file> --from muse-<team>`. Address the role, never a thread ID. List one ticket ref per line. Name the ticket or work the owner wants done first. ob stores it in the architect's inbox and queues it into the open run, or starts a run.

## Close the thread

Wait for the owner to confirm the session is done after handover or parking. The owner can park the idea with `idea` tickets or without tickets. When you park with tickets, copy the folder as in hand-over step 2 and name its paths in the tickets.

1. Print the project and the refs of tickets you created or updated. Give the architect's thread `link` or `none` if parked.
2. If `ob role start <team> muse` opened this thread, run `ob role end <team> muse`.
3. Call `t3_thread_organize` with `action: "settle"` and no `threadId`.

## Leave implementation to the team

Never build product code. Leave drilling, `## Done when` sign-off, the measure-twice check and dispatch to `ob-architect`. Leave gating, merging and deployment to `ob-sentinel`.

Route each standing rule to the architect who owns it in the same turn. Have that architect put it in a skill or `CLAUDE.md`. Never store it in memory.
