**The owner picks the readers, their models and how many run per complexity range.** The owner sets them on the dashboard's **Models** page (`/models`) or with
`ob review readers set|rm|range`; both write the server's setting, so every machine reads the same
set. The ranges cover complexity 1-10.
`ob review readers --complexity <n> -q` prints the legs a row scored n can run, one per line; `ob review run` (How to
run) starts the first and, only when round 1 calls for it, adds one more reader from the same list (never a model `ob review readers --complexity <n> -q` does not print for the range). Which readers run, on which model, and on which ranges is configuration, never this skill: run what `ob review readers` prints, and do not assume a reader or a range from memory. OpenCode is no longer a review runner: a reader or model id
on `opencode:`, `opencode/` or `opencode-go/` is refused by name and never runs.

How the readers run:

- **A Claude reader** (run by `claude -p` through `review-leg.ts`) passes no `--effort`. **No Claude reader runs a review on `high` or above unless the owner explicitly asks for it.**
- **A Codex reader** (`codex:<model>`) runs ephemeral `codex exec` in the read-only sandbox. The leg disables web search, apps, plugins, hooks, browser, computer use, image generation, subagents and all effective MCP servers. It prints the last answer and records usage from JSON events.
- **An Antigravity reader** (`antigravity:<model>`) runs through `agy --sandbox`.

`deepseek` and `luna` are retired: they are no longer part of the review setup. A models profile, `review_readers`, or a leg named on the command line that names either (or a model id that does) is refused with a clear message, and no leg runs them.

A reader the owner left on is run (choosing is the owner's).

Every leg run is recorded: `review-leg.ts` writes one line per attempt (wall time, model, diff size, exit, tokens where the tool leaves them) to `review-legs.jsonl` beside the models file, and `ob models legs` prints the trend per model per day. Run the leg from your rebased worktree so the diff size is right.

- **Where a leg's model comes from.** `review-leg.ts` names no model. It takes a reader name or a model id.
  A reader name runs on the model `ob review readers --json` gives it (the active profile's `review` in `model_routes`
  with the local models file laid over it, else ob's defaults) and prints `review-leg: <leg> runs <model> (review readers)`
  on stderr; a name the readers do not hold fails, naming `ob review readers`. A model id any route prints
  (`ob models get <route>`: `claude-*`, `claudeAgent:<model>`, `antigravity:<model>`, `codex:<model>`) runs on that
  model. A `codex:` model runs through Codex, an `antigravity:` model runs through `agy`, a `claude-*`, `claudeAgent:` or `claude:` model through claude, and
  any other provider is refused by name (an OpenCode one as a removed runner), never sent to claude. If the readers cannot be read (API down) the leg fails by name; report it as failed.
