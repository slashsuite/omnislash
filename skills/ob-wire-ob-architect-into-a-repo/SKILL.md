---
name: ob-wire-ob-architect-into-a-repo
description: Register a repository with ob, verify its shared project rules and team home, and start its architect in T3 Code.
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# Wire the ob architect into a repo

Use the team home and T3 Code role runs. Keep public project conventions in the checkout and private tracker, dispatch and landing instructions in the configured project rules.

## Steps

### 0. Register the project and its team

Steps 1, 2, 4 and 6 need the project in `ob` and in its team. The name is the repo's checkout basename. If `ob project list` does not show the repo, ask the owner
for its kind and team, one question at a time, with the kinds and teams `ob project list` and `ob t3 team list` already show as the options (and an icon and a display name for a new team). Register it on their answers:
`ob project add <name> --kind <kind> --team <team>` (for a new team, first run
`ob t3 team add <team> --icon <emoji> --display-name <Name>`), with `--remote <url>` when the repo has one, then `ob t3 team home <team>`.
Every project is in a team (`ob t3 team show <team>` lists it; `ob t3 team move <project> <team>` moves it, then run
`ob t3 team home <team>` for both teams).

Match the repo in `ob project list` by its remote or checkout basename, not only by name. If the repo is already listed and ob-new-project did not register it in this session, ask the owner to confirm its team, and move it only on their answer.

Done when: `ob project list` shows the repo and `ob t3 team show <team>` lists it under the team the owner named or confirmed.

### 1. Write `AGENTS.md`: the repo's conventions

Sections that matter, because the architect and every builder read them:

- **Tracker.** Which one, and what is *not* available. Check first: `git
  remote -v` and `gh auth status`. A repo with no remote and no `gh` auth is
  `ob`-only; say so explicitly so nobody reaches for GitHub issues.
- **Brief format.** On a repo other than OmniSlash `ob spinoff brief` finds no
  `wayfinder/tickets/<ref>-*.md`, so it falls back to the ob item's title +
  body. That fallback IS the mechanism: put the brief in the body with
  `## Drilled`, `## Done when` and `## Do not`. Follow [readiness review](../ob-brief-review/SKILL.md) before dispatch.
- **The gate.** Exact commands, run from the worktree, plus anything the
  build needs beyond typecheck/test (a deploy dry-run, a browser check). Note
  that a fresh spinoff worktree has no `node_modules`.
- **Landing.** The repo's convention: branch, then PR, then `ob-land` squash-merge (the team's sentinel's). Every
  repo except omnibus records the verdict with `ob spinoff state`, never a `State:` line. Outside OmniSlash, nothing of
  ob goes in the branch, commits or PR.
- **Invariants.** The rules this codebase punishes you for breaking. This is
  where the repo's real knowledge goes; keep the ones that cost an actual bug.

### 2. Verify private project rules

Read `ob project rules <project>` alongside the checkout's `AGENTS.md`. An empty result can mean there are no private rules. Resolve missing expected rules in the team's configured rules directory before dispatch. Keep them out of the public repository. Every builder receives those rules at launch.

### 3. Verify the team home

Run `ob t3 team show <team>` and confirm the member checkout. Refresh the team home with `ob t3 team home <team>` if needed. Check its member list and keep project-specific rules with the project.

### 4. Check the repo against the standard stack

Read `<your OmniSlash checkout>/skills/ob-new-project/STANDARD-STACK.md` and compare the repo with
each of its sections. File **each deviation as its own ticket** on this repo's `ob` project (`ob add "<deviation>" --project <repo>
--body "<brief>"`, brief headings as in step 1). Do not fix any of them while wiring; they are built
like any other ticket. Check `bunfig.toml` first and always: `linker = "isolated"` and `globalStore = true` are required, and a repo without them is ticketed `high`.

Done when: every section of the standard is either matched or ticketed, and you can name the tickets.

### 5. Verify access

Check `ob skills doctor --json` for the role skills and resolve missing links. Verify the checkout with `git status` and confirm the team home and member paths in `ob t3 projects`.

### 6. Start the repo's architect run

Use T3 Code. Project registration in ob does not register a checkout in T3.

If `ob t3 projects` does not list the repo checkout, ask the owner through the question tool to add it in T3 Code with a default model. On their answer, check that `ob t3 projects` lists the checkout with a default model; if not, ask again. Then, in the repo checkout:

```bash
ob role start <team> architect
```

That opens the architect run in a new T3 thread, titled `<icon> <display name> · architect` from the team's labels
(`ob t3 team edit <team> --icon <emoji> --display-name <Name>`), pinned, with auto-settle off, and seeded with
`/ob-architect` and the start brief. It records the thread on `architect-<team>`. **Never hand-title the thread.**
`ob` routes by the run's thread id, not the title. Re-running while the run is open must print
`run <id> is open, thread <id>; nothing launched`. `ob role status <team>` shows the open runs. The sentinel run
starts by itself when the first handoff arrives; the muse is a run-and-close skill: the owner
starts `/ob-muse` in a fresh thread for one exploration. To make an existing thread the architect's run,
run `ob t3 architect <team> --thread <threadId>` in place of `ob role start`.

## Gotchas

- Never `pkill -f "vite dev"` or similar from inside the repo you are working
  in: `-f` matches your own shell's command line and kills it.
- The ob service restarting mid-task loses a tool result mid-edit. Re-run the
  verification rather than assuming.
- `is directory a git repo` in the environment block is unreliable; check with
  `git status` when it matters.
