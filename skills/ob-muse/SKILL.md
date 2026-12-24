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

**Answer from the discussion first.** A product form can need facts about the idea, such as privacy items, overlap, budget or roles. Answer what only the owner knows, such as budget or roles, from what the owner already said in `design.md`. Answer overlap from `ob` and the checkouts. For privacy (POPIA), list in `design.md` the data the design stores, reads or sends. Say that no POPIA requirement applies only when none of that data identifies a living person or a juristic person, or when the owner said so. When that is so, do not ask the owner to pick checklist items. If the form still needs an entry, propose "not applicable" with the reason. Show each answer with the words or data it rests on, and record both under **Design**. For these facts, ask only what you cannot settle. This never replaces a review finding question, a mock-up or diagram question, or the completion yes. You may propose an answer, but never sign or approve for a person.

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

For all other ideas, show the design in this order.

### 1. Flowcharts

Write all diagrams in Mermaid. Put the flowcharts in `flow/`. Render each diagram to SVG with `bunx -p @mermaid-js/mermaid-cli mmdc -i X.mmd -o X.svg -t neutral -b transparent`. A Mermaid CDN script gives a blank preview.

Show one overview of the main stages first. Then show one subchart per stage in the same order.

Start each subchart with `from <previous stage>`. End it with `to <next stage>`. Use `Start` and `End` at the outer ends of the flow.

Draw the path that moves work forward. Name paths that stop, such as rejection or cancellation, in one line below the chart. Draw any branch that the owner made a decision about.

Split charts with more than about 10 nodes. Check each chart at the width the owner sees. Split or redraw it until a person can read the labels and follow the arrows.

### 2. Sequence diagrams

Show one sequence diagram per stage in `sequence/`. Use the actual people, agents, products and systems as participants. Show the main path. Mark each hand-off with a note.

### 3. Architecture diagram

Show an architecture diagram in `architecture/` only if the idea adds or changes a service, store, integration or data flow. Show the affected parts and their connections.

### 4. Mock-ups

Read the product's theme and app shell. For a new product, agree on a look with the owner.

Make HTML mock-ups in `mockups/` for each screen and screen state the idea adds or changes. Use the product's look and safe example data. Work on one stage at a time.

Show each diagram and mock-up with `html_preview` or `html_render` where available. Put the SVG markup inline in the HTML, not as a link to a local file. Otherwise give the owner its absolute path. Ask one question per mock-up, and one per set of diagrams (the overview with its subcharts, the sequence diagrams, or the architecture diagram). Record the answer before you continue. Show each revision again.

## Get an independent review

Use a different model family. If you are a Claude model, use `gpt-6.3-astra`. Otherwise use `claude-opus-5-5`.

Run the reviewer through `delegate_task`. If that tool is not available or cannot run the selected model, use a Claude subagent for Claude or `codex exec -m gpt-6.3-astra -s read-only -C <checkout>` for GPT. Pass the Codex prompt on stdin.

Save a screenshot of each mock-up state in `mockups/` (for example with `html_render`, else with the preview or browser tool you have). Give the reviewer the `mockups/*.html` files too. If you cannot take a screenshot, the reviewer reads the HTML instead. Save the output of `ob list --open --project <project>` for each affected project in the folder. Save the `ob show <ref>` output of each related open ticket there too. Give the reviewer `design.md`, the diagrams, the screenshots, those ticket lists and ticket bodies. Give it read access to each affected project checkout. Keep your own verdict out of the prompt.

Ask the reviewer to check all five points.

1. The design includes every current owner decision. No current decisions contradict each other.
2. Each stage has an owner, an entry, an exit and a done check.
3. The diagrams match the design and mock-ups. A person can read them.
4. The design does not duplicate or conflict with open tickets or existing code, except where it names what it extends or replaces.
5. The design contains nothing unsafe or unlawful.

Ask the reviewer to mark each finding as a blocker or a non-blocker. Ask it to name any check it could not complete.

Save each review and its outcomes in `review-N.md`. Take each finding to the owner one at a time with the question tool. Record the owner's answers and decisions in `design.md`.

Fix each safety or legal blocker, or show the owner why it does not apply with the question tool. Record that in `review-N.md`, then run the review again. That reviewer must agree before it counts as closed. An owner downgrade of another blocker closes it without a rerun. The owner can downgrade any other blocker with a reason. Record that reason.

Run the review again after any change to product behaviour, decisions, diagrams or mock-ups. Recording owner messages, answers and downgrade reasons does not by itself make a review out of date. An answer that changes behaviour or a decision does. Give the next reviewer the recorded downgrades. It keeps each one unless the design under it changed. **The last review must cover the current design, complete every check and leave no blocker open.**

If no reviewer can run or a check remains incomplete, tell the owner. Offer to keep exploring, wait or park the idea. Do not hand it over.

## Hand over after the owner's yes

1. Check the last `review-N.md` against the rerun and pass rules in the review section (not needed for a tiny idea). If it fails them, go back to that section first.
2. Copy the exploration folder to `~/dev/<team>/home/.muse/<same name>/`. Skip the copy if both paths point to the same folder. Keep `.muse/` out of the team home's git with the same exclude line.
3. Create tickets on the right project with `ob add` or update existing tickets with `ob note`. Include the decisions, the owner's own words and the paths to the design files in the team's home.
4. Send one message with `ob send <team> architect --body-file <file> --from muse-<team>`. Address the role, never a thread ID. List one ticket ref per line. Name the ticket or work the owner wants done first. ob stores it in the architect's inbox and queues it into the open run, or starts a run.

## Close the thread

Wait for the owner to confirm the session is done after handover or parking. The owner can park the idea with `idea` tickets or without tickets. When you park with tickets, copy the folder as in hand-over step 2 and name its paths in the tickets.

1. Print the project and the refs of tickets you created or updated. Give the architect's thread `link` or `none` if parked.
2. If `ob role start <team> muse` opened this thread, run `ob role end <team> muse`.
3. Call `t3_thread_organize` with `action: "settle"` and no `threadId`.

## Leave implementation to the team

Never build product code. Leave drilling, `## Done when` sign-off, the measure-twice check and dispatch to `ob-architect`. Leave gating, merging and deployment to `ob-sentinel`.

Route each standing rule to the architect who owns it in the same turn. Have that architect put it in a skill or `CLAUDE.md`. Never store it in memory.

Do not use em or en dashes in your own writing.