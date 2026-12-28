---
name: ob-arena
description: "Opt-in: several candidates attempt the same artifact, a judge from another vendor scores them, and the best one takes the strongest parts of the others. Only when the owner types /ob-arena or says yes to an architect's suggestion."
disable-model-invocation: true
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-arena

**Opt-in only**, for when the owner chooses to spend the tokens, such as a week with low usage. Run it only when the owner invokes it by name, or when they say yes to an architect's suggestion. An architect may suggest it only while the week's usage is 15 or more points under pace; see `skills/ob-architect`, Claude usage pacing. No architect, builder or watchdog starts an arena on its own judgment.

Use it when one attempt would lock in the wrong shape: a schema, an API surface, a hard-to-reverse design, a page layout. It costs about four to five times one attempt. `ob-marketing-copy` already runs its own arena for site copy; use that for copy. Never use an em dash or an en dash in anything this skill writes.

## 0. Say the cost, then go

Read the weekly pace as in `ob-swarm` step 0 and, before step 2, tell the owner in one line: the candidates, their models, the pace. They chose to run it, so go on.

## 1. Frame

Every candidate gets the same prompt, so the prompt is the contract.

1. **The artifact** each candidate produces: a design note, a schema, a component, a full change.
2. **The rubric:** 3 to 6 criteria you can grade for this task. Candidates never see it; the judge and you use it.
3. **The runners:** at least three, from at least two vendors where the task allows: Opus at default effort, plus one or more models from another vendor that `delegate_task` can run (`orchestrator_capabilities` lists them), which bill outside the Claude week. More runners for more design directions.
4. **Where each works:** its own `wt` worktree for code, else `$TMPDIR/arena-<slug>/candidate-<letter>/`. Candidates are labelled by neutral letters (A, B, C) from here on.

## 2. Fan out

Start every candidate at once as a T3 delegate (`delegate_task`), each with the task, the shared grounding (the ticket's `## Drilled`, the files in scope), its own output place, and an instruction to return the artifact plus a short note of the alternatives it weighed and rejected. Machine rules as in `ob-swarm` step 2. A candidate never pushes, opens a PR or merges. A candidate that produces nothing: go on with N-1 and say so.

## 3. Judge

Once all are in, one read-only judge from a vendor other than this thread's (so not Claude when this thread runs on Claude) scores each letter on each rubric criterion, with its reasons, and names a base. Meanwhile you read every candidate end to end and score it criterion by criterion yourself, without looking at the judge's sheet first.

## 4. Pick a base

Agreement with the judge confirms the base. Disagreement means a bias or a vague rubric: read both rationales before deciding. Between two close ones, take the one a later maintainer can extend most easily: the cleaner boundary, the smaller API.

## 5. Graft

Walk each losing candidate once more for what is worth taking into the base: usually one or two things each. Fold each in by hand so the result reads as one design. If the candidates converge, say so and ship that shape with no graft. If they diverge wildly, the frame was too loose: tighten step 1 and ask the owner before running again, rather than averaging.

## 6. Verify and land

Verify the result like any other work. Code goes through the normal flow (`## Done when`, a builder or the arena's base worktree, a PR the architect gates); the arena's other worktrees are removed. Report: the base and why, the judge's verdict, each graft and the letter it came from, what was rejected, and the verification result.
