## Rate every dispatch

Use the active ob Models profile. Score the work and pass `--complexity <score>`. Leave model, provider, fallback and effort selection to ob. For an unscored [model trial](trial.md), only the non-scoring coordinator may inspect launch identities. The blind procedure overrides all model reads and announcements.

### Choose the score

Decompose by behaviour and ownership under [Drill down](drill.md). Each independently reversible piece gets its own ticket, files, Done when checks and build row. Follow the one-builder and scoped admission rules.

Use the supported score scale from `ob spinoff --help`. Pick the score by difficulty before looking at model costs. Document the reason in `--note` and tell the owner. Use these anchors along the scale, independent of configured range boundaries.

- Straightforward work follows an existing pattern with all decisions made. Name the exact files, edits and gate command. Decide or split any open design choice first.
- Familiar functionality needs some structure but has a foreseeable implementation and proof. Examples include a bug fix, component, test suite or bounded refactor.
- Difficult work involves interacting constraints, concurrency, migrations, live infrastructure, security or recovery. Explain what makes it hard. Investigate unresolved choices before dispatch.

Line counts, PR age, queue priority, usage targets and a desire for a different model never determine the score. Preserve existing recorded scores across priority changes.

### Dispatch and verify

Before each new launch or retry, read `ob models show --json` on the dispatch machine. Require a successful read without `server_error`. Find the one `builder_ranges[]` entry whose inclusive `from` and `to` contain the score. Stop on missing, empty or ambiguous configuration. Never infer a range from a tier alias, historical mix or prior run.

Run `ob spinoff <ref> --complexity <score> --note '<why>'` with the applicable dispatch flags. Omit `--model` and `--effort` unless the owner explicitly requests a per-launch override. Configured effort, including high effort or an unset provider default, is already authorized. Never add a skill-level approval threshold, preflight every fallback's default, or copy a profile value into a flag. Respect CLI refusals. Use a requested approval flag only with the owner's actual instruction, never invent a quote.

Verify the actual provider, model and effort with `ob spinoff show <ref>` and the launched T3 thread. Compare the observed selection to the matching chain and effort, allowing for recorded route moves, per-model settings and explicit overrides. Report the score, reason and actual selection. An unset configured effort requests the provider default. If actual effort is not exposed, say it is unobserved. A configured fallback may differ from the first entry. Investigate unexplained differences without silently editing a live thread or changing the profile. Builders keep their assigned thread across compaction.

Review ranges are separate. Use the row's recorded score with `ob review readers --complexity <score> -q`. Never derive readers from builder ranges or change them to follow a builder fallback.

### Retry

Fix missing context first and repeat readiness on changed briefs. Before a third attempt at the same failure, verify the premise both attempts shared through a targeted investigation or spike. Re-score only when evidence changes the difficulty. A queued row can be re-rated. For a launched build, settle its old thread before re-dispatch under the normal recovery rules. Follow the separate spike procedure for investigations. Never raise effort or switch models just because a build failed.
