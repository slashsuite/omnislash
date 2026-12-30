**`ob spinoff <ref>`**. Architect dispatch is spinoff. `exec: spinoff` only, never
`exec: subagent`, never `--agent`. The owner steers in T3. Follow the verdict and handoff rules in `ob-spinoff`.
Do not wrap the brief in a self-gating procedure.

For a deploy request, apply `ob-land` step 5 for the target project. Verify the revision and required smoke before reporting success. Never race automatic deployment.

- Record `exec: spinoff` on the ticket where the tracker supports it (your main repo: the `exec:` field / an `exec:*` label).
- Nested `claude -p` hangs claude-in-claude.
- For scoped admission follow **Enabled projects (scoped admission)** in the [entry guide](SKILL.md). Otherwise builders run one per repo (see "One builder per repo by default"); more only past the 98% no-conflict bar.

## Dispatch: the spinoff brief

Name prerequisites in each brief and link dependent PRs in landing order as URLs become available. A shared contract can land before independent consumer PRs only if current consumers still pass. If no sequence keeps each PR green under the project's stage rules, stop and escalate to the owner before dispatch.

Give the builder the ticket's ask, Drilled findings, Done when, scoped files and verification commands. Use fixtures or injected seams in tests, never live networks or databases. Include CLI and API documentation when surfaces change. Require `ob-spinoff` for verdicts, publication and handoff. On private omnibus use the final commit and PR body for the verdict. Elsewhere use `ob spinoff state` and the private report. A builder never pushes main or merges. Stop blocked or partial work before publication. Require owner approval before handing off a needs-human build.

**Run the gate through the repo's TASK RUNNER, not raw ad-hoc commands.** Your main repo is a moon workspace
(`.moon/workspace.yml` + one `moon.yml` per project): the brief says `bunx moon run <project>:typecheck` /
`moon run <project>:test` / `moon run <project>:build` / `moon run --concurrency 3 :typecheck :test`, or `taskslash moon
:typecheck :test` where `taskslash status --json` exits 0 (the client on PATH is used only when its `status --json` answers, else `~/.cargo/bin/taskslash`),
and `ob lease run cpu:browser -- <command>` for a browser run (and the **moon MCP** for the project graph), NOT `cd apps/X && bunx tsc`/`bun test`. A repo still on Nx uses `bunx nx <target>
<project>`; otherwise use that repo's documented runner.
