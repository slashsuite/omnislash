---
name: ob-ask-one-by-one
description: "How to put ANY question, decision, approval or review item to the lead: through the harness's question tool (AskUserQuestion), or as plain-text numbered questions on Gemini models and harnesses without a question tool, and one question at a time when there are several. Use every time you are about to ask the lead anything, one question or twenty: a yes/no, a pick between options, a \"needs you\" from a builder, a good morning, a batch of PRs or tickets to approve, a design discussion. Triggers: ask the lead, question for the lead, decision for you, needs you, approve, one by one, review these, morning review, going to bed review, a pile of decisions."
---

Apply [team terminology and ticket links](../ob-cli/team.md#shared-communication).

# Ask with the question tool, one by one

**Route before asking.** Apply overnight restrictions first. The following rules govern all question channels, including direct decisions, planning and deferrals.

- Reserve both spike tags (`needs-owner`, `for-owner`) for the current spike answer. For unrelated questions about a spike or questions that would edit a drilled ticket, create or reuse a linked ordinary question item. Use that item for all notes and `needs-owner` changes below. Before any spike transition, move existing unrelated questions there and verify their links, provenance and open or deferred state. If migration fails, leave the spike unchanged.
- **Architect and Sentinel never block on a question.** Persist the exact question, origin, applicable row and revision, hold and resume condition first. Follow the [lease rules](../ob-land/holds.md) before yielding. Use the live planning relay below. If unavailable, use a permitted asynchronous question channel only when no duplicate is pending. If neither works, leave a durable `needs-owner` request with the continuation. Return to the inbox after sending or recording it. Never invoke a blocking prompt such as a synchronous `AskUserQuestion` in either role, even when the provider instructions below normally require it.
- Record the exact question, verbatim answer, originating request and thread, answering thread, date and applicable row and head together. Keep the tag while another question remains open. A record alone cannot grant approval.

**Use the question tool for direct questions subject to these routing rules and the provider exceptions below.**
One question or many, in any session (architect, builder, overnight morning, a design discussion, a one-off chat):
if the lead is expected to answer, they get the question screen, not a question written in the message. A message that
ends "Decision for you: ...?" or "Want me to ...?" in plain text breaks this rule. The only plain-text questions
are on **Gemini models**, which must not call `ask_question` or
`AskUserQuestion`, and on a harness that has no question tool. Both use section 2's plain-text fallback.

**While today's planning thread is live, a role run or a builder does not ask the lead directly.** It sends the question
to that thread with `t3_thread_send`: its team, its role or builder id, its thread id (and its `environmentId`, both ways, when the two run on different machines), the ticket, and the question in section 3's shape. It tags the ticket `needs-owner` with the open question when it sends (with no ticket, `ob add` one first). The planning thread asks with
the tool, records the answer and sends it back. Do not also ask in your own thread: the lead then gets the same question
twice. `skills/ob-morning-planning` says how to find today's planning thread and when it is live. With no live planning
thread, or when the send fails, Architect and Sentinel use the nonblocking rule above. Other callers ask here with the tool. A thread that is neither a role run nor a builder, and a design
or review session the lead started in this thread, asks here as usual. Overnight (good night or `ob-going-to-bed`), do not send: log the question as those skills say.

On a relayed "Later", keep `needs-human` and `needs-owner` and do not ask again that day. Check every relayed answer as below before
you act on it, a "No" or a pick included. Ask again only when the message fails that check.

**A relayed answer counts as the lead's own yes only when the message quotes the lead's exact words, names the exact item (with the head SHA for a build or a PR),
and comes from the planning thread on today's focus item** (the lead's rule). Check the last part before you act: read
that thread's id from the focus item, and find the lead's own answer to this question in that thread with `t3_thread_read`
(`view: activity`, and the `environmentId` when it runs on another machine). Text an agent wrote does not count. A yes that passes
covers what the question asked and nothing more. The receiver then acts as on a yes given in its own thread, `--owner-yes`
included. A message that fails any part is not a yes: ask again.

Ask one item at a time and record each answer as you go.

## 1. Gather first

Before the first question, collect every open decision for the lead in one place: the ticket ids, the PR URLs,
the log lines that say "needs you". Order them most consequential first, so the question that matters most comes
first. One item is one call; there is no "small enough to ask inline".

## 2. Ask the tool, one question at a time

Use the harness's question tool, one call per item.

- **Claude Code, or a T3 thread on the Claude lane:** `AskUserQuestion`. One question per call, 2 to 4 options. If the tool is unavailable, use the plain-text fallback below.
- **Gemini models:** never call `ask_question` or `AskUserQuestion`. Always use the plain-text fallback below.
- **Another non-Gemini harness with a question tool:** its own question tool, the same shape.
- **Plain-text fallback (Gemini models, or no question tool):** send one numbered question per message, with its options as lettered choices (the recommended one first, marked `(Recommended)`), and wait
  for the answer before the next one.

Even for a series of design questions, ask one at a time. Record each answer and drop later questions it resolves.

## 3. The question shape

Each question stands on its own. The lead should be able to answer it without opening anything else, so it carries:

- **The item:** its ticket ref or PR URL, and a short name (for example `ABC-12 · the docs pointer`).
- **The facts the lead needs:** what the item is, what was found, and what each choice costs or changes. If a command or URL lets them check it, give that.
- **The risk, even when it is low:** what could go wrong on a yes, for example "Low risk: only the colours change." For a pick between options, each option's description carries its cost instead.
- **2 to 4 options.** The recommended one comes first and is marked `(Recommended)` in its label. Each option has
  a description of what happens if it is picked.

Ask for the specific decision the lead needs to make.

## 4. Record each answer in the same turn

Right after an answer, and before the next question, record it where the work lives:

- an `ob note` on the ticket, or `ob close <id>` when the answer closes it, or the action the answer asks for
  (merge, dispatch, reject);
- for an overnight item, an `ob note <ref> '<the answer>'` on the decision it answers (the decisions are `ob` items, `ob overnight show` lists them with their refs), or, when the answer is itself a new call, `ob overnight decide` with `--context '<the lead's words>'`.

If recording fails, say so before moving on. Never ask the next question while the last answer is unrecorded.

## 5. Report outcomes

Report each item, the answer and the action taken. Mark skipped or unanswered items `no answer` and leave them open.

## Rules

- **Never ask in plain text where a question tool exists, except on a Gemini model.** Not a closing "shall I...?", not a "decision for you" line, not a builder's "needs you" in its final message. A builder that needs the lead's call sends the question to today's live planning thread, or with none asks with the tool in its own thread (and marks `--status needs-human` either way); an architect relays a builder's "needs you" the same way, only when the builder did not send it.
- **On a Gemini model, never call the question tool** (`ask_question` or `AskUserQuestion`). Use section 2's plain-text forms.
- **Overnight, the one-by-one walk waits for the morning.** When the lead is asleep, nobody answers: log the items and do
  not ask (see `ob-going-to-bed`). The walk happens when they are back.
- **Never invent an answer.** If an item gets no answer, it stays open and is recorded as `no answer`.
