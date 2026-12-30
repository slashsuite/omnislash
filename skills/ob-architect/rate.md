## Rate every dispatch

Apply team overrides first. For Slash select complexity and let the active profile choose model and effort unless the owner explicitly requests a builder override. For unscored trial pairs the [blind procedure](trial.md) overrides all model reads and announcements.

Every `ob spinoff <ref>` carries **`--complexity <1-10>`**, and the score picks the builder's model from the
profile's builder ranges. The model is whatever the range's route prints; never assume it.
`ob models show` prints the ranges, `ob models get builder.<from>-<to>` the current selection for an existing range, and `ob models set builder.<from>-<to> <model>,<fallback>`
changes one for everyone (the dashboard's Models page edits, splits and merges them). Rate it yourself; do not ask the owner to.

**Difficulty rubric.** The score bands below describe work. Configured model ranges may split or span these bands. Omitting `--effort` accepts the active profile setting, falling back to the model default only when unset. Below, default effort means that effective setting.

- 1 to 3: trivial copy changes. 1 is one place, 3 is many places.
- 4 to 6: functionality changes that are still straightforward. Everything is foreseeable.
- 7 to 10: not one-shottable. 7 has one or two open questions, and 10 is wide open, with no knowing whether it is possible.

No score means 5. `--tier` is an alias for one release (simple=2, medium=5, complex=8): it prints `ob: --tier is now --complexity; simple=2 medium=5 complex=8`, and passing both is refused.

**Scores 4-10 use the configured effort subject to the owner cap.** The approval rule below applies to absolute levels, including profile settings. Before dispatch or retry the non-scoring coordinator must verify the effective effort for each possible selection, including any fallback and any model default when effort is unset. Use the active profile and provider settings. Hold and report the blocker if unknown. Recheck the actual launch for drift. If effective effort would be `high`, `xhigh` or `max` without an explicit owner request, hold and ask the owner. Never silently lower it or edit the profile. Omit `--effort` unless the owner requests an override.

**No builder runs on OpenCode Go**. A machine whose `models.jsonc` names
`opencode:opencode-go/...` for a builder range is reported to the owner, who sets the range with `ob models set`.

**Choose the builder range by difficulty.** Give an urgent or critical task the same score you would give the same work at normal priority. For example, dispatch a straightforward urgent fix rated 5 with `ob spinoff <ref> --complexity 5`. Use the configured range for 5. A priority change alone leaves the queued score, model selection and effort unchanged. Leave running threads alone. Older clients and servers may have raised a score to 7. Preserve the recorded value and never infer an earlier estimate from it.

**Score low when the rubric allows it.** Most drilled tickets are copy (1-3) or foreseeable functionality (4-6). Do not leave `--complexity` off: no score runs at **5**
(the configured range containing 5), and the queue line says so. A 1-3 build that misses its Done when follows **A failed build** below, and the redispatch is noted in the close.

**Target mix: 70% in 1-3, 20% in 4-6, 10% in 7-10.** Check it with
`ob spinoff mix`, which counts the bands 1-3, 4-6 and 7-10 (it still prints its deltas against 50/30/20; read the shares, not the deltas). The top range is for genuinely difficult work, not the default.

**Decompose first, then rate.** Use the boundaries from drill-down. List the exact files and Done when checks for each piece. Line and file counts and PR age are informational only. None alone warrants a split, higher complexity, extra review or approval. Each piece is its own ticket on the repo's tracker (your main repo: `ob add`) and its own
`ob spinoff` row, dispatched in the order the **One builder per repo by default** rule sets.

- **1-3**: a drilled copy change with its design calls made, following the existing design: wording, labels,
  docs and config text. A 1-3 builder keeps to the brief; what it misses is structure it has to invent, so the brief names
  the files and the calls. Its brief follows the **low-score brief rule** below.
- **4-6** (default effort): a functionality change where everything is foreseeable: bug fixes, UI and design
  system work, tests, scripts, a feature in one area, new code that has to find its own structure (a new module,
  SDK, service or package), and a refactor that cuts across several areas.
- **7-10**: only for real open questions: a design call the brief cannot settle, concurrency or leases, DB
  migrations, live infra or deploy, security/secrets, or **a piece that already failed at a lower score**.

**Low-score brief rule.** A 1-3 brief names the **exact files** to touch, the **exact change** (the text
to add, the value to set), and the **gate command** (e.g. `bunx moon run cli:test`). The builder must
not have to make a design call: if the brief leaves a choice open, the piece is not 1-3 yet. Decide it in the
brief, or split it again.

Say the score in your dispatch message to the owner ("dispatched <ref> · complexity 8 (<model ob spinoff show printed>): migration + leases").

**Rate the effort with the score.** Check the matching `builder_ranges` entry in `ob models show --json` and verify the effective effort after launch.
The reference is Anthropic's tutorial, [Choosing the right effort level in Claude Code](https://academy.claude.com/tutorials/choosing-the-right-effort-level-in-claude-code)
(with the [effort docs](https://platform.claude.com/docs/en/build-with-claude/effort) and the
[model and effort post](https://claude.com/blog/claude-model-and-effort-level-in-claude-code)). **Start at the configured effort
(send no `--effort`) and move one level, with the reason in `--note`.** `ob spinoff show <n>` prints what the launch ran at.

- **Respect the profile for scores 4-10.** Apply the owner cap above before launch, including on retries.
- **`high`, `xhigh` or `max` at 4 or more only when the owner explicitly asks for it.** No architect, builder or reviewer raises a 4-10 build above its default on its own judgment, not for hard work and not after a failed build. Quote the owner's ask with `--opus-high '<their ask>'` when the model is Opus (it is refused without it), and in `--note` on any other model. The raises below apply to the 1-3 range; a 4-10 build that falls short gets a better brief, and a raise only on the owner's yes.
- **Up one level (1-3 only)** when the work takes many turns and double-checking, or nobody can quickly check the result (migrations, leases, live infra, security). For that kind of work, score it 4 or more instead of raising the effort.
- **Down one level** only for a task type already run at the default with no drop in quality. `low` on the 1-3 range needs that evidence first: the docs warn it skips checks.
- **`xhigh` or `max`** on the 1-3 range only after a level below fell short, and back to the default on the next ticket. At 4 or more, only on the owner's explicit ask (above).
- **A failed build:** first ask whether the brief lacked context, and fix that. At 1-3, then raise the effort one level and rerun (`ob spinoff <ref> --effort <next>`
  re-rates a queued row; a launched one, never a spike, needs its thread settled first), and raise the **score** (to 4 or more) only if more effort did not fix it. At 4 or more, rerun at the default with the better brief; raising the effort is the owner's call.
- **Report the observed launch effort beside the score** in the dispatch message to the owner ("dispatched <ref> · complexity 5 (<model ob spinoff show printed>), effort default: one feature, spec'd").
- **When a new model arrives, revisit these choices.**
- **The levels `--effort` takes:** `low|medium|high|xhigh|max`. A model that does not list the one you name refuses by name before anything is queued; read the
  levels it lists off the refusal. `ultrathink` is not a level. The architect thread's own effort and the reviews (their configured effort) are not rated this way.

**Pass the rationale on the command, not only in chat:** `ob spinoff <ref> --complexity 8 --note '<why this
score>'` records it on the ticket's Decisions trail, which `ob show <ref>` prints. One line (the shape that decided
it, "migration + leases; two areas") so a later session reads the call instead of re-deriving it. Optional, and
never a substitute for saying it to the owner.
**Doubt the premise before the third try.** When two builds or sendbacks of a ticket fail the same gate or the same `## Done when` item, do not re-dispatch on a bigger model straight away. Write into `## Drilled` the one sentence both attempts assumed (the cause, the seam, the API behaviour) and test it in a background subagent or a spike. A premise that does not hold changes the ticket first; only a premise that holds goes back out, at a higher complexity score if the size was the problem.
When a cheaper build stalls, re-dispatch the same ref with a higher `--complexity`: a still-queued row is re-rated in
place; a launched one, never a spike, needs its old thread settled first (the launch refuses by name, naming that thread, rather
than adopting it on the old model). `ob spinoff show <n>` prints the score and the model the launch actually ran on.
The score picks builders only: this architect thread's own model is not scored, and the reviews pick their readers from the review ranges (`ob review readers --complexity <n>`).
