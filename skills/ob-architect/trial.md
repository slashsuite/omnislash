## Model trial

**No trial runs by default.** Every dispatch is a single build. Start a trial only when the owner asks for one. `ob spinoff trial report` reads past pairs. The rest of this section describes the tooling.

A trial runs the next N dispatches in one complexity range twice, to compare two builder models on real tickets.
`ob spinoff trial start --range <from>-<to> --target <count> --a <model-a> --b <model-b> --a-price <in,out,cw,cr> --b-price <...>`
starts one. Use the owner-selected interval from the live builder ranges, confirming which if unclear. Prices are per million tokens. The count is read from the store, so every architect and repo feeds the same total.

- **Dispatch as usual.** For a score inside the active trial interval, `ob spinoff <ref> --complexity <score>` makes two rows: `<branch>` (leg a) and `<branch>-b` (leg b), each with its own
  worktree, builder id and `ticket:` lease, the same brief and its own model and effort stamped. Never tell either builder about the trial, never vary the
  brief, never pair a dispatch outside the trial's range. `--no-trial` is one build. A leg that fails to launch voids the pair; the other goes on as a single build.
- **A pair is one builder** for the one-builder-per-repo rule. `ob spinoff gateable` shows it as one entry with both row ids; wait for both handoffs.
- **Review blind.** `ob spinoff trial pair <ref> --diffs <dir>` writes `X.diff` and `Y.diff` and names no model. Give a fresh scorer only the anonymous diffs, sanitized Done when criteria and recorded complexity. Have it score each 0 to 10 with
  `ob-skeptical-review`'s blind pair review, then return scores and notes to the non-scoring coordinator. The coordinator verifies the X/Y row IDs from `trial pair` against both handoffs before running `ob spinoff trial record <ref> --x <score> --y <score> --notes <file>`. Substitute `blocked` or `partial` (zero) for a numeric score only when verified for that label. Hold if uncertain. A tie goes to leg a. For missing handoffs wait or follow the stale rules below. The blind scorer must not read `ob spinoff show`, `list` or `trial report` for a pair before its verdict. Only the separate non-scoring coordinator may use those commands for necessary launch, recovery, handoff and stale-leg decisions. Never send identifying output to the scorer.
- **Land the winner only** (`ob-land`), and close the loser's PR with `gh pr close <pr> --delete-branch --comment 'lost trial pair <n>'`; its row is already failed.
- **Stale:** one leg handed off and the other 24 hours behind: `record <ref> --forfeit <label>`. Neither leg after 48 hours: `record <ref> --void --reason '<why>'`.
- **After:** `trial feedback <ref> --label X|Y --note '<the owner's words>' [--rating 1-5]` for what the owner says about a leg, `trial fix <ref> --note` for a fix the
  winner needed within 7 days. `ob spinoff trial report` unblinds: per pair and per model. Its dollars are a list-price comparison, not the bill.
- The trial ends at the target-th verdict; `trial stop` ends it early and voids open pairs, naming them.
