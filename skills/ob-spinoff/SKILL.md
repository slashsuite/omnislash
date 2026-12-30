---
name: ob-spinoff
description: "Use for an ob ticket assigned to a spun-off agent or when the owner requests the self-gate. Follow the ticket brief to run a demo, answer a spike or build, gate and hand off a PR."
---

# ob-spinoff (spinoff operating procedure)

**Run `ob show <ref>` first.** Never add AI attribution. Resolve links beside this skill. Choose one path by exact tag, in order.

1. `demo` takes precedence over `spike`. Follow only the [demo procedure](demo.md), including the selected §0 rules it names. Never commit or open a PR.
2. `spike` uses §0 and §1 within the investigation scope, then the [spike procedure](spike.md). Only commit a requested report. Skip build verdicts. For initial and revised report PRs require green CI on the exact head. Every answer requires a last `claims-review: <N> cut, 0 open` line with each leg. Record direct decisions with `ob note` and relay them to the architect. Before handing off a revision, confirm feedback cleared `needs-owner` and kept `for-owner` so handoff sends a fresh answer even on the same commit. Wait for owner acceptance. Never merge or close.
3. For a build, open or create the §1 report first. Follow §§0–5 and the assigned project's `AGENTS.md` and `ob project rules <project>`, including visual gates. Report each gate via status. The team sentinel gates the PR head, merges, deploys and closes ordinary team builds. Follow the project's assigned gating role outside teams.

## 0. Orient + stay visible

Group independent reads into one tool call and reuse results until their inputs change. Keep dependent actions ordered and check each exit status. Never combine or skip required gates, fresh head checks, heartbeats or lease renewals. For long commands, wait on the running process until completion or the next required heartbeat. Handle messages and failures immediately. Use §4d for CI.

Use the launch builder ID in `ob agent` commands (branch on OmniSlash and omnibus, lowercase ticket ref elsewhere). Keep the assigned branch. Use the actual Git branch for Git commands. Register with `ob agent register --id <branch> --ticket <ref>`. Use `--holder <id>` only for an authorized inherited architect hold. Stop on any other live holder. Never bypass a hold with `--no-lease`. Heartbeat during work with `ob agent heartbeat <branch>`. Handoff releases only your own leases.

Before each phase run `ob agent register --id <branch> --status <status> --note '<what>'`. Use `working` for builds, `readying` for gates, `blocked` for impediments including scope questions, `needs-human` before asking the owner. Once asked, stay parked until answered, then restore `working`. Never write T3's `run` or infer a verdict from it.

Use absolute paths for destructive commands. Avoid unattended permission prompts. If no permitted alternative works, block and report the refusal. Carry out approved account steps in order and report each. Ask before unlisted steps, irreversible actions or external messages.

Use `ob-ask-one-by-one` for owner decisions. For owner-only prerequisites, register `needs-human` with the step and no link. Follow `ob-ask-one-by-one` routing. Give a direct instruction with location and purpose. No verdict, PR footer or handoff yet. Verify the result, fix and ask again if needed, or block if impossible. Then finish normally. Put post-deploy-only checks in the PR and handoff instead.

## 1. Build (in your worktree only)
Keep every repo change in your assigned `wt` worktree on branch `<branch>`: small, focused, trunk-based. Outside the worktree, write only (a) the build handoff report in **Build scope**, its missing parent directories and the adjacent `before.txt` and `before.png` capture files, (b) temporary files from `mktemp "${TMPDIR:-/tmp}/ob-spinoff.XXXXXX"`: `--body-file`, `--answers`, the spike `--report` handoff file, PR body and reword files, (c) claims-review briefs, reader outputs and missing parent directories at the paths `ob-skeptical-review` names, and (d) only for an assigned `ob-ux-hill-climb` leg, its private kit under `~/dev/ux-hill-climb/`. Runtime + package
manager is Bun. DB is Drizzle (`drizzle-orm/bun-sqlite`) via the `orm()` builder, NO raw SQL in app queries; a
new table is an ADDITIVE, non-destructive migration in `apps/cli/src/db`. Tests use fresh in-memory / temp DBs
only, NO live network and NO live DB.

**Build scope (builds only).** See **Build scope in every project** in `ob-architect`. As your first build action, open the handoff report at `$HOME/.local/state/ob/handoffs/<project>/<row-id>/report.md`. Create it and its parent directories only if absent. Never truncate an existing one. Use the ticket's project ID (`project` in `ob show <ref> --json`) and the row ID (first number in `ob spinoff show <ref>`).
- Record scope from the complete original launch for this claim. Copy the final `## Build scope — declared` heading and its JSON line verbatim, or the `## Build scope — conservative (<reasons>)` heading and any accompanying JSON verbatim. Only if the complete launch has no block, write `## Build scope — none` in the report. This report marker records absence, never permission. For confirmed absence only, use the configuration lookup in `ob-sentinel` gate step 2. Proceed only if scoped admission is unconfigured or disabled. For enabled or unknown admission, block as below.
- Keep the original record through send-backs and credit relaunches. To recover missing evidence, use the original-launch lookup in `ob-sentinel` gate step 2. Include settled threads for a credit relaunch, match the claim uniquely and read all pages of the first launch message. Restore only from that message. Never use a replacement launch or `ob spinoff brief`. The row does not store the block. If lookup fails, the launch is incomplete or ambiguous, the report conflicts with it or absence fails the checks above, preserve the evidence, register `--status blocked`, run `ob send <team> architect --body-file <file> --from <builder-id>` (the launch builder ID) with the ref and evidence gap, and wait.
- Update `## Done check` and `## Skeptical review` in the same report for each handoff. On omnibus paste only a declared block immediately before `## Done check` in the PR body at §4c. Elsewhere pass the report as `--report <file>` at §4d.
- For a declared build, change only paths in top-level `writes`. Match literal repo-relative files or descendants of listed directories at a slash boundary. No globs. Before each commit inspect `git status --porcelain --untracked-files=all` and `git diff --cached --name-status --no-renames`. Before each push and at handoff inspect `git diff --name-status --no-renames origin/<base>...HEAD` as well. Include lockfiles, regenerated snapshots, committed generated outputs, deletes and both rename paths. Ignored, untracked artifacts do not count. Even required docs, help, tests and snapshots (§3) must fit. For conservative or verified absent scope, follow the usual rules.
- Before expanding the brief or declared scope, stop. If you already know the build requires wider declared `writes`, first record the §2 verdict with `ob spinoff state <ticket> blocked --reason '<paths and why>'` (on omnibus commit with `State: blocked` and the reason per §2). Keep the worktree intact. Never hand off that build or widen its declaration. It needs a separate ticket and launch with a new brief.
- For both a confirmed need and a question about scope, notify the architect. Run `ob agent register --id <branch> --status blocked --note '<paths and why>'`, then `ob send <team> architect --body-file <file> --from <builder-id>` (the launch builder ID) with ref, paths and reason. Use the team from the launch prompt or match `project` from `ob show <ref> --json` to `id` in `ob project list --all --json` and read `team_name`. End the turn and wait.
- For a scope question without a confirmed block, resume only if the architect directs an in-scope solution or approves expansion under a conservative or absent block. Then register `--status working` and continue as agreed. If consultation confirms the need for wider declared `writes`, record the blocked verdict as above, register blocked, send the architect a follow-up confirming the verdict and wait for a separate ticket and launch. Never resume after that verdict.
- Use §2 `partial` only for splits that do not wait for wider writes. Check paths yourself before handoff. The sentinel validates `writes` manually. If you find extra paths or the sentinel sends them back, revert your extra edits and re-gate or follow the expansion procedure. Never edit the saved block.

Keep one independently reversible behaviour with its tests and docs. Block and propose a split for unrelated work or mixed changes to shared tooling, root config, contracts, migrations, dependencies or bulk formatting. Size and age alone do not affect routing, review or approval.

Before changing existing behaviour, save a real local reproduction, failing test, output or measurement in `before.txt` beside the report. Use sanitized local fixtures only. For standalone visual uploads use the repo recipe and save the URL or adjacent `before.png`. Skip separate captures for combined comparisons or absent upload recipes. Skip the reproduction for new features without a baseline, refactors or chores without observable behaviour changes, docs, spikes and cases reproducible only externally, in CI or after deploy. Capture locally observable bugs, including nonvisual ones.

Before adding or editing browser tests, running Storybook or Playwright, changing marketing copy, starting a dev server or sharing its URL, read [browser and site rules](browser-and-site.md). Apply the rules for the relevant activity, including lease exemptions.

Stay in the current T3 thread across compaction. Keep its model and effort. If the work exceeds its assigned complexity, explain why and stamp `needs-human` for architect reassignment. Priority alone never changes complexity. Never kill or restart someone else's process or force-release a live lease.

## 2. COMMIT on your branch and record the build verdict

**Push meaningful checkpoints.** Group related edits, tests and review fixes into coherent, working commits. Push the first working checkpoint early for conflict detection, then each independently recoverable milestone, before a planned pause or handoff, and when another worker needs the branch. A passing test or individual finding alone need not trigger a push. Never defer all work to handoff or publish a broken intermediate state. Use `git push -u origin HEAD` first, then `git push`. Open the PR only at §4c.

Inspect the §1 scope before each commit and push. Stage all intended paths including new files explicitly. No `git commit -am`, merge, commit or push on main, or stale-tree squash. Use `<type>(<area>): <subject>`, ticket scope only on private omnibus, never a bare item number. Types: `feat fix docs chore refactor test perf build ci style revert`. Add `!` before the colon for breaking changes. Apply §4c privacy rules to every commit.

Before every push (including the first), visual upload, PR creation and handoff run `ob-land` step 3's refreshed target comparison. Before opening a PR or rebasing a proven conflict, check `git log --oneline <fork>..origin/<base> -- <paths>` and search the base and open PRs for duplicate behaviour. If another change owns it, stop and register blocked with the SHA or PR. After a rewrite check `git range-diff` for lost work or resurrected changes. Follow the repo's visual instructions, including uploads.

**Verdict.** Private omnibus uses final commit and PR footers `State: <verdict>[: <reason>]` and `Gate: <results and review>`, with separate `Look at:` and `Run:` lines as needed. No verdict in interim commits. Elsewhere run `ob spinoff state <ticket> <verdict> [--reason '<reason>'] [--gate '<results and review>']`. Refresh the verdict after any handoff fix, including every post-handoff omnibus commit.

- `landable` requires all acceptance criteria, green applicable gates and mergeability.
- `needs-human` means built and gated but awaiting owner judgment. Give the actual decision question, never an outstanding prerequisite. Follow [owner questions](owner.md).
- `blocked` names the missing decision or access and who can provide it.
- `partial` names unmet criteria. Keep each reason to one short line.

## 3. Gate via moon (report each)

Report each applicable result. Check `ob next` still loads for CLI work. Use project typecheck and tests for feedback. Follow `ob-land` step 3 for CI, local checks, visuals and cache rules. Run `ob gate run` as required by the repo and review driver. Check the 097 migration fingerprint in `platform/cli-db/test/db-migration.e2e.test.ts` for reviewed additive changes only. Every CLI command must appear in `ob --help`. Update the CLI command reference and guide with CLI changes.

- Before any flake reproduction or on a test failure, suspected flake or PixelSlash failure, read [failure handling](test-failures.md) before retrying, reporting or reproducing. Record the original failure. Never hide it by retrying, raising timeouts, skipping or quarantining. Never load the shared machine to reproduce a failure. Flake reproduction on the MacBook is off. Report PixelSlash failures immediately.

Before `landable` load `ob-skeptical-review` and run `OB_REVIEW_DIFF_BASE=<checked-target-sha> ob review run <ticket>`. Follow its reader, failure, credit and rebuttal rules. Resolve every finding, record all readers and keep the checked target throughout each review. A conflict rebase requires fresh review. Include gate results, `skeptical-review: N cut, 0 open` with per-leg results, live proof and remaining deploy checks in the readying note.

## 4. Finish sequence: the single completion path

**(a)** Record §2's verdict. **(b)** Register §0 status with gate facts for `landable`, the question for `needs-human` or the remaining work for `blocked` or `partial`. Record the handoff question here but continue through PR creation and CI before asking it in (d). Keep partial work `working` unless waiting on the owner. Stop here without a PR for blocked, partial or missing verdicts.

**(c) Open or update the PR.** Follow `ob-land` steps 1–3 and 4a through creation. Run the full guard with the intended PR title before opening. Use a Conventional Commit title describing the reason for the whole change. Start the body with the problem, then `## What changed`, `## Before`, `## After` and `## Testing`. Compare the same case using §1 evidence and real results. If unavailable describe the old and new behaviour or knowledge. Never fabricate evidence or undo work to reconstruct it. Use only repo-provided screenshot URLs in the matching section, combined comparisons in After. Add CI URLs when available before handoff. Name the repo commands, outcomes, pending checks, absent local checks and post-deploy verification. Keep private wrappers out. Use only public-safe evidence in PRs. Local paths belong only in private reports.

For builds, record every acceptance item, including failures and unchecked items, with evidence and what it proves under `## Done check`. Leave ticket boxes for the sentinel. For spike reports use the spike procedure without build footers. On omnibus builds append `## Skeptical review`, the saved declared block if any, `## Done check` and matching verdict footers after Testing. Elsewhere keep the private review, scope and Done check sections in the §1 report. Outside private omnibus, omit ticket refs, State/Gate/Visual lines, architect, builder, spinoff, omnibus, private ob commands and AGENTS.md from commits and PRs. OmniSlash product terms are allowed when relevant. Never add attribution. Fix rejected metadata and recheck any changed head.

On T3 use `link_pull_request` unless already linked. On creation, takeover or resumption, including draft and spike PRs, verify repo and branch. Read the current ID and title with `t3_thread_list` immediately before renaming via `t3_thread_update` (omit threadId). Preserve status markers and description, replace stale PR numbers, use `<ref> · #<number> · <description>` and fill gaps from `ob show`. Skip identical titles. Report ambiguity or failure and continue checks.

**(d) Handoff.** Follow `ob-babysit-pr`. In T3 use `watch_pull_request` once, end the turn, reuse the watch on wake and unwatch when relinquishing. Elsewhere use `pr-wait <N> --until green`. Verify HEAD matches the exact open PR head and require green CI there. Check required visual reviews separately. A pending PixelSlash review stays owed, failure blocks. Reserve `--ci-unchecked '<why>'` for genuinely unreadable CI. A scan or measurement with no new commit can hand off without a PR.

For landable work run `ob spinoff handoff <ticket> --report <file> --tier-fit <lower|right|higher> --tier-fit-why '<reason>' [--note '<summary>']`. Rate whether cheaper, assigned or higher complexity was needed. Always reuse §1's report except on omnibus, where the PR body replaces `--report`. A refusal means no handoff. Read the reason. For already-landed work follow `ob-land` §1 recovery. Retry only after fixing a recoverable cause. Never bypass the guard. A successful handoff releases your holds and sends the readying note.

For `needs-human`, wait for green CI on the open PR before asking explicitly for handoff. Route through today’s live planning thread if available, otherwise follow `ob-ask-one-by-one` (Gemini asks in plain text). Provide the absolute report path outside omnibus. Require owner approval through `/ob-spinoff-handoff` or verified planning-thread relay for this build. Only on that relay may you pass `--owner-yes` yourself.

**(e) Stop.** Report status, user impact, verification, gate results, PR URL, material findings, missing readers, deviations, live changes and any owner action. Keep private evidence in the report. Never merge, deploy or close. After handoff the gating seat handles conflicts except on spike reports. On send-back, read the request, fix on the branch, commit, re-gate, push, repeat §4 with the updated verdict, gate facts and affected PR sections, then hand off after green CI.

## 5. Not high-confidence -> stop

If gates fail, the spec is unclear or the approach is shaky, leave the worktree intact and report what remains. Follow §2 for the verdict and matching status. Use §0 for owner-only steps before a verdict. Never report incomplete work as done.
