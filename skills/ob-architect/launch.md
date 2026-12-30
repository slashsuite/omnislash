# Launch and leases

Dispatch every build with **`ob spinoff <ref>`**. That opens a T3 thread: `ob spinoff` resolves to the `t3`
launcher. The `spinoff_launcher` setting is `t3` (the code default, and the only value `config set` accepts). The thread runs on the
**model its complexity score picks**, on the T3 project's own provider: see "Rate every dispatch" in SKILL.md. `spinoff_engine`
only picks which transcript reader the row is stamped with, not the model.
The owner steers. The builder hands off a landable build after green CI. A needs-human handoff requires explicit approval through `ob-spinoff-handoff`.
`ob agent register` is a registry write, not a launch. Never `ob spinoff --agent`.

`ob spinoff <ref>` launches in the same invocation: it prints the thread id, or refuses by name and queues nothing new when another session holds the ticket's `ticket:`/`worktree:` lease. A later scope claim refusal leaves the row queued (Enabled projects in SKILL.md). There is no drain daemon to wait for. Name the dispatched ticket in `--note` only. `ob spinoff` takes the item's ref, its legacy number or an alias, and names the row, branch, worktree and builder by the ref (the ref, or its lowercase form), so the lease is `ticket:<ref>`. `--ticket` on this architect row claims `ticket:<n>`, and `ob spinoff` refuses under that hold unless you pass `--holder architect-<team>`. After `ob spinoff`, register with `--no-lease` and release `ticket:<n>` if this row already holds it. A later register that omits `--ticket` keeps the recorded ticket and claims it again, so `--no-lease` stays on this row until the builder holds the lease. A gate is the exception: hold `ticket:<n>` only while you are landing it, and dispatch under it with `ob spinoff <ref> --holder architect-<team>`. Done when `ob spinoff show <n>` is building and `ob lease status` does not show `ticket:<n>` held by this architect.
