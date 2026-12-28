---
name: ob-verify-a-project
description: "Write, or keep honest, a project's verify section: how an agent launches the app, checks it is healthy, drives it the way a user does, captures proof and cleans up, plus a map of its user features. Use when a project has no scripted way to prove its behaviour, when asked to document a project so an agent can run it, for a verify or feature-map audit, or on the regular docs-match-code pass."
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-verify-a-project

A project is documented correctly when an agent that has never seen it can launch it, drive one feature and prove the result from its docs alone. `repos/<project>/AGENTS.md` says how to gate a repo; this skill adds how to run it.

Two modes: **write** (the project has no verify section) and **upkeep** (it has one; check it still matches the code). Never use an em dash or an en dash in anything this skill writes.

## Where it lives

In your main repo (the one `ob project rules` reads from), beside the repo's private rules: `repos/<project>/verify/README.md` (the verify section) and `repos/<project>/verify/features/` (one file per user feature, plus a `README.md` index). For the main repo itself, `repos/<main project>/verify/`. Add one line to `repos/<project>/AGENTS.md` pointing at it, so `ob project rules <project>` and every builder brief reach it. For the main repo itself the pointer goes in its root `CLAUDE.md` instead: never create a `repos/<main project>/AGENTS.md`. A public repo carries none of this.

## Write mode

1. **Read the repo, do not ask the owner.** Answer from the code, its `package.json`/`moon.yml` scripts, README and existing e2e specs; ask them only what you cannot observe.
   - **What the user touches:** web UI, CLI, API, Home Assistant card, library. Name the main one and list the rest.
   - **Launch:** the repo's own dev command, the port from `ob ports next` bound with `--host`, env vars, secrets by `ob secret` name only, seed data. A dev server address you write is the LAN URL `ob ports` prints, never `localhost`.
   - **Drive:** existing Playwright or Storybook specs first, then the T3 browser (`preview_*`), `curl` for an API, a plain shell for a CLI. Prefer stable handles: ARIA roles and names, `data-testid`, route paths, command names.
   - **Isolate:** can two instances run side by side (ports, data dirs, DB)? If not, the section says so, and an agent refuses to drive an instance it did not start.
2. **Write `verify/README.md`** with these sections, every command real and taken from this repo (no placeholders):
   - **Launch:** the exact command, how to tell it is ready to use (not just that a port answers), from an empty data dir, migrations and seed included, and how to stop it.
   - **Doctor:** one read-only check that says the instance is worth driving: process up, right commit, port owned by this run, auth valid.
   - **Drive:** the recipe, with real selectors and commands. Browser runs follow the repo's rules: `ob lease run cpu:browser --` (marketing sites exempt), Chromium only.
   - **Evidence:** what to capture and where it goes (under `$TMPDIR`, never `/tmp`). Drive the real user path, not test-only endpoints; capture the action and the state it leaves, and check side effects (rows written, files, messages) as well as the screen. A dry-run mode is checked by observing what it skips, not trusted by its name.
   - **Cleanup:** stop what this run started, by PID or unit, never by process name. Cleanup never deletes the evidence.
3. **Seed the feature map.** `verify/features/README.md` lists the top 3 to 5 user features (from routes, commands, menus, docs). Each feature file has four parts: `Sub-features`, `How to get to it (as a user)`, `Driving it`, `Gotchas`. Each drive step says the action, the command, and the state that proves it. When seed data lacks what a journey needs, the journey reports a failure and the reason goes in `Gotchas`; never weaken the journey to make it pass.
4. **Prove it before you ship it.** Run your own section once end to end: launch, doctor, drive one mapped feature, capture evidence, clean up, then confirm the evidence still exists where the section says. Fix what fails, and run cleanup after every failed attempt. A verify section that was never run is a draft.
5. **Land it** on a `chart/…` branch and its PR (`docs(<project>): verify section and feature map`). It is prose, so it needs no ticket (CLAUDE.md, skill text), but a helper script it ships is code and goes through a ticket and a builder.

**Done when:** `verify/README.md` has all five sections with real commands, the feature map has 3 to 5 feature files, `AGENTS.md` (main repo: `CLAUDE.md`) points at it, and the PR body names the feature driven in step 4 and where its evidence is.

## Upkeep mode (the docs-match-code pass)

A feature map goes stale the moment the app changes. Run this on a project whose verify section exists, when an architect's queue reaches it or when the owner asks.

1. **Index.** The features README lists exactly the files beside it. Fix missing, extra or dead entries.
2. **Read each feature against the source.** One read-only delegate per feature file, in parallel, each returning: what the feature does per the source, the source entry points, any place the map is wrong (with `file:line`), and one drive recipe. Delegates never drive the app and never edit.
3. **Look for missing features.** Recent commits that add a user-facing route, command or screen the map does not list. Name the source path before calling one missing.
4. **Drive every feature once, live.** Required even when the source reads clean. Run doctor before the first drive and after any failed one. A feature that cannot be reached is `unreachable` only with the concrete prerequisite named (auth, a device, external state); a prerequisite the map does not name is a doc gap.
5. **Sort each problem:**
   - **Doc out of date:** the map or the commands are wrong. Fix them in this pass.
   - **Drive gap:** the feature works but the recipe cannot drive it. Fix the recipe and drive it again.
   - **Product broken:** the app no longer does what it should. File a ticket on the project; never change the docs to match broken behaviour.
6. **Finish with one outcome, said plainly:** `clean` (every feature read, each driven or `unreachable` and at least one driven, nothing to change, no PR), `changed` (one PR of proven fixes to the verify files only, never product code), or `blocked` (what stopped it; always this when no feature could be driven, with any doc gaps listed in the report and no PR).

**Done when:** every feature file was read against the source and driven once or named `unreachable` with its prerequisite, each problem is sorted into one of the three kinds, product breaks are ticketed, and the outcome is reported.
