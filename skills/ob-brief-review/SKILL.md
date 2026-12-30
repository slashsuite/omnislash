---
name: ob-brief-review
description: "Run the architect’s blind Measure twice check on a drilled build ticket before dispatch."
---

# Measure twice

**`ob spinoff` enforces this.** `ob spinoff <ref>` and `ob spinoff queue <ref>` normally refuse a new build dispatch, leaving no row, with no `## Drilled` section, no `## Done when` item or no `go` recorded for the ticket's current body. Editing the body, `ob note` included, needs a new check. A re-dispatch or sendback of a ticket with a live row (queued, launching, building or handed-off) is not gated; for failed or landed rows only, the CLI can reuse a go on the unchanged body. Still recheck moved sources or main under Drill down. See the documented `--no-check` exception below and the separate Spikes procedure in [the architect guide](../ob-architect/SKILL.md). A ref that resolves to no ob item is refused first, row or no row.

After drilling and before dispatch, score the ticket. Have the reviewer score the same text blind. Compare questions and file lists even when scores agree.

**Score each criterion 0, 1 or 2; the total out of 14 becomes a percentage. A 2 needs a quote from the ticket.**

| Criterion | 0 | 1 | 2 |
|---|---|---|---|
| problem | nothing said | symptom or ask only | cause or need stated, or no diagnosis needed |
| scope | must discover where the change goes | area named | files or places named and verified to exist |
| done | no end condition | implied or partly checkable | yes/no conditions someone else could check |
| design | decisions left open | some made | made, or none to make |
| proof | no idea how to prove it | tests implied | says how it is proven, including what tests cannot show |
| unknowns | open questions nobody named | some named, or assumptions not checked | lists the assumptions it rests on and how each was checked, and none still open would change the work |
| size | independent behaviours or mixed ownership | verification or rollback boundary unclear | one independently verifiable, reversible change |

1. **Seal yours.** Write your scores, expected files and a two-sentence "does" in scratch, away from the ticket (`ob note` appends to the body) and away from the text the reviewer reads. Include deletes, both ends of moves and committed generated outputs in `files`. For scoped admission also supply a complete version 1 `scope` (OmniSlash `apps/cli/docs/guide.md`, **Build scope**), with `deletes`, `moves` and `generators[].outputs`. Omit ignored, untracked outputs from both lists.
2. **Run the reviewer.** On the model `ob models get reviewer` prints (this machine's `~/.config/ob/models.jsonc`, then the server's `model_routes`). A route prints its entries in order on one line, separated by `, `, followed by ` (effort <level>)` when the route sets an effort (for example `claudeAgent:claude-opus-5-5`, `antigravity:gemini-4-neon`, or a bare `claude-opus-5-5`). Each entry is `<model>` or `<provider>:<model>`; the effort belongs to the route, not to an entry. Use the entries in order, moving to the next only when one fails on a model error. A `claudeAgent:` entry runs on Claude with the prefix removed (`model:` gets `claude-opus-5-5`, never the prefixed string); an error from passing a prefixed or malformed id is your mistake, fixed and retried on the same entry, never a model error. An entry whose provider your harness tool cannot run (an `antigravity:` or `opencode:` model inside the `Agent` tool) means stop and tell the owner: this check must be read-only, and no other CLI here is guaranteed read-only (`agy -p` runs shell writes without asking). Never guess another model. Every other route this skill or another skill reads with `ob models get` is read the same way. Run it through your harness (on Claude: `Agent`, type `Explore`, `model:` that model, background). If the route is missing or prints nothing, stop and tell the owner; never pick a model yourself. A reviewer that fails says so and never counts as a pass. Give it the ticket text from `ob spinoff brief <ref>`, omitting the appended Build scope so prior sheets stay blind. Tell it whether scoped admission is enabled and supply the Build scope schema from OmniSlash `apps/cli/docs/guide.md` when enabled. Then give it this prompt:

   ```
   You are checking a ticket before a builder starts it. You have only the text below, and read-only access to
   the repo; you may `ob show` tickets it names. Do not change anything. Say what you would do, then score the
   ticket on the criteria below. Include deletes, both ends of moves and committed generated outputs in files. Exclude ignored,
   untracked outputs. When enabled, add the supplied version 1 scope shape as a top-level scope field alongside
   files. Fill it independently, including deletes, moves and generators[].outputs. Use empty lists for none. Return JSON: {"does": "<two sentences>", "files": ["<repo-relative path>", ...], "done_means": [...],
   "questions": [...], "scores": {"problem":n,"scope":n,"done":n,"design":n,"proof":n,"unknowns":n,"size":n},
   "evidence": {"<criterion scored 2>": "<quote from the ticket>"}}
   Flag missing outcomes, exclusions violated by the plan or absent proof as questions.
   For each done_means item, say who ticks it, from where, and with what access; score done 1 when any item
   cannot be ticked from the builder's worktree with the builder's access.
   ```

   followed by the criteria table.
3. **Record it, then compare by rule.** `ob spinoff check <ref> --architect <json|file> --reviewer <json|file> [--resolutions <json|file>]` computes the verdict and puts it on the Decisions trail; ob calls no model, so both sheets arrive after the fact and neither side saw the other. The architect's sheet is your own sealed sheet, in the same JSON shape as the reviewer's, with your own `does`, `files` and `done_means`, plus `low: {"<criterion>": {"why": "...", "raises": "..."}}` for every score under 2. Never start it from the reviewer's sheet: on 262 of 472 audited tickets the two file lists were identical, so there was no second view. Pass the reviewer's sheet exactly as it came back; never write your answers into its `questions`. Your answers go in `--resolutions`, one entry per reviewer question in order: `[{"q": 1, "how": "edit", "note": "<what changed in the ticket>"}, {"q": 2, "how": "dismiss", "note": "<why no change is needed>"}]` (`--questions-resolved` was replaced by it and is refused). **A question on done, proof or unknowns is answered only by an edit to the ticket** (its `## Done when`, `## Drilled` or the unknowns it lists), never by a one-line dismissal: every one of the 7 audited misses a reviewer question named had been dismissed in a line. The gate reads the item's body, not the launch text: a hand-written `--brief` or a later edit to a ticket file in your planning maps does not void a `go`.
   - **go:** every reviewer question has a resolution: an edit to the ticket, or a dismissal with a reason. Only questions gate (show the scores, gate on questions), because the audit found the scores and the gap did not separate misses from first-time lands.
   - **no-go:** a reviewer question has no resolution. The output prints each one with its text.
   - **Read, do not ignore, the `read:` lines.** They are printed and stored, and do not refuse: either side under 70 or any 0 (more planning may be owed: drill down, run a spike or split, not a reworded ticket), more than 15 points apart (you high and the reviewer low means the plan is in your head, not the ticket; reviewer high and you low means you know something unwritten), or no shared file path. Act on one by changing the ticket and checking again when it points at a real gap. An old record that says `investigate` or `read the gap` still refuses at the gate until the body is checked again.
4. **Change the ticket and repeat**, with a new sealed score, a new reviewer and a new `ob spinoff check`, at most twice. A score rises only when the ticket changed. Neither score ever moves to close the gap: lowering your own score after a refusal, with the ticket unchanged on that point, is gaming the check, a hack to get the criteria to pass. The gap closes only by changing the ticket and re-running the reviewer; your sealed score stays what it was unless the ticket's change gives it a reason to move.

**A low score is yours to answer.** If you are not confident, more planning or more investigation is needed. A hard limit on the confidence is not practical, but dispatching anything below 70% is inadvisable. The score measures readiness, not difficulty: a hard ticket scores high once it is planned, and its difficulty shows in the complexity score and any split, so "it is a hard ticket" answers nothing. Every criterion you score under 2 carries a line in your sealed scores: why it is low, what would raise it. Then, by what is missing:

- **Findable by reading or asking:** drill down more (the extra read in [Drill down](../ob-architect/drill.md)), or ask the owner if the call is theirs. Rescore.
- **Only knowable by trying:** a spike under [Spikes](../ob-architect/SKILL.md#spikes). Record findings on this ticket. Rescore only after owner acceptance.
- **Mixed scope:** split by behaviour and ownership, then score each piece.
- **Still under 70 after that:** dispatch only with a stated reason on the trail (`ob spinoff <ref> --no-check '<why>'`): what was tried and why waiting would not help. An empty reason is refused.
