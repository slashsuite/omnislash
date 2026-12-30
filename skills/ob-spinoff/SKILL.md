---
name: ob-spinoff
description: "Use for an ob ticket assigned to a spun-off agent or when the owner requests the self-gate. Follow the ticket brief to run a demo, answer a spike or build, gate and hand off a PR."
---

**Ticket links.** In user-facing text, link every ticket mention, including repeats, table entries and both ends of a range. Show only the full ticket key. For ob, replace both REF tokens in `[REF](https://omnislash.madangryscientist.com:5070/tickets/REF)`. For other trackers use the ticket’s own URL. Preserve literal commands and code.

# ob-spinoff (spinoff operating procedure)

**Run `ob show <ref>` first.** Never add AI attribution. Resolve links beside this skill. Choose one path by exact tag, in order.

1. `demo` takes precedence over `spike`. Follow only the [demo procedure](demo.md), including the selected §0 rules it names. Never commit or open a PR.
2. `spike` uses §0 and §1 within the investigation scope, then the [spike procedure](spike.md). Only commit a requested report. Skip build verdicts. For initial and revised report PRs require green CI on the exact head. Every answer requires a last `claims-review: <N> cut, 0 open` line with each leg. Record direct decisions with `ob note` and relay them to the architect. Before handing off a revision, confirm feedback cleared `needs-owner` and kept `for-owner` so handoff sends a fresh answer even on the same commit. Wait for owner acceptance. Never merge or close.
3. For a build, open or create the §1 report first. Follow §§0–5 and the assigned project's `AGENTS.md` and `ob project rules <project>`, including visual gates. Report each gate via status. The team sentinel gates the PR head, merges, deploys and closes ordinary team builds. Follow the project's assigned gating role outside teams.

## 0. Orient + stay visible
- Nobody is there to answer a permission prompt. Use absolute paths in destructive shell commands, and do not wait on a prompt. Take another way, or record `blocked` (§2) and say what was refused.
- **A step only the owner can do comes before the verdict, never in it.** Some work needs the owner to act: a Google sign-in, a device in their hand, a web page you cannot drive. (A planned account change you can run yourself stays yours, next bullet.) Stamp `ob agent register --id <branch> --status needs-human --note '<the step, no link>'` first, then ask as a plain instruction, not through the question tool (where to send it: `skills/ob-ask-one-by-one`): what to do, where, and what it proves (`Sign in to Google once at <url>, so we can see the new sign-in path work.`). No gate line or PR footer, and no `/ob-spinoff-handoff`: nothing is ready yet. Once they reply, register `--status working`, then check the result yourself. If it failed, fix it, stamp `needs-human` again and ask again. If it worked, finish the build and gate (§1 to §3), then run §4 in order from (a), recording the verdict for what is left: `landable` when nothing needs their judgment, so you hand off yourself. If the owner cannot do it, stop on `blocked` (§2). If the step can only run after the merge and deploy, do not ask for it now: name it in the PR body and the handoff as the check after deploy.
- **A planned change to the owner's own accounts is not asked step by step.** When your ticket lists the steps of a cut-over or setup on the owner's own infrastructure (Cloudflare, their GitHub repos and secrets, DNS) and the owner has said go on it, run the listed steps in order without asking again, and report each one in your handoff. Ask only for a step that is not on the list, anything destructive with no way back, or a message to another person.
- **`<branch>` in an `ob agent` command means your builder id:** the branch in OmniSlash and omnibus, the lowercase ticket ref (`hc-7`) in any other repo, whose branch is a title slug. The launch prompt names it.
- Heartbeat while working: `ob agent heartbeat <branch>`. Keep status current. Do not prompt `/rename`.
  `ob agent register --id <branch> --status <status> --note "<what>"` (on a t3 thread, `needs-human` also puts `🙋` in front of the thread title and the next status that is not `needs-human` takes it off). Stamp the
  status BEFORE the phase starts, so the sidebar is true while you are in it:

  | status | when |
  |---|---|
  | `working` | building |
  | `readying` | running the gate |
  | `needs-human` | parked on the owner: a question, a visual judge, any input. Stamp this, THEN ask. Stay on `needs-human` until the answer lands. |
  | `blocked` | cannot proceed, including a scope question for the architect (§1). Use `needs-human` for a question awaiting the owner |

  Those four (plus `planning`, the architect's) are the ONLY statuses. `launching`, `failed`,
  `resolving-comments` and `manual-review` are retired: register refuses them. The first two are the
  **spinoff row's** words (`ob spinoff list`), and `needs-human` covers what `manual-review` meant: built
  but not confident is a question, so stamp `needs-human` and ask it (§4, the closing message).
- **`status` is yours; `run` is T3's, and you never write it.** A `t3` row also carries T3's own run state
  in a separate `run` field, written only by the mirror. `ob agents` prints `status · run`
  (`working · running`), and the two disagreeing is information, not a bug. `--json` keeps them apart.
  **Landability is never read from `run`**: the verdict (§2) is.
- **Your registration holds the ticket's lease unless you registered UNDER an architect hold.** `ob agent register --id <branch> --ticket <ref>` claims `ticket:<ref>` when the ticket is free (`<ref>` is your row's ticket ref, `AB-12` style for a row with a per-project ref, and `<branch>` its lowercase `ab-12`); `ob agent register --id <branch> --ticket <ref> --holder architect-<team>` registers under a hold that architect already has and leaves it in place. `ob agent heartbeat <branch>` keeps **your** leases alive; the handoff (§4) releases only leases you yourself acquired, never the architect's `ticket:` hold. **Heartbeat during long builds** or the lease expires and another session may take your ticket. If register is refused with `held by <id>`, **register under it with `--holder <id>`** rather than passing `--no-lease`: another session is working that ticket. Subsequent `ob agent register --id <branch> --status …` (no `--holder`) leaves that inherited hold as it is.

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

**Keep the assigned behaviour with its tests and docs.** An 800-line React date picker belongs in one PR when it is verified and reverted as a unit. Date filtering and unrelated CSV export need separate PRs even on one page. Even a one-line shared root config edit belongs in its own PR, as do shared tooling, contracts, migrations, dependency updates and bulk formatting. If the brief mixes those scopes, even with all files listed, stop before building and report the proposed split to the architect as blocked (§0, §2).

Line and file counts and PR age are informational only. None alone calls for a split, higher complexity, extra review or approval.

**Capture the Before case first, when you fix or change existing behaviour.** Before you edit the implementation, keep one real case of the problem: a read-only command and its output, a failing test (an existing test, or a new regression test run before the fix; on a temp DB when it touches a DB), or a number. Save it, and any screenshot PNG or uploaded URL, in `before.txt` (or `before.png`) beside the §1 handoff report, outside the worktree, so compaction does not lose it, other builders do not overwrite it and `git add -A` does not commit it. Use only local fixtures, even for read-only commands. Never use a live DB or external service for this comparison. Keep private data out and follow the target repo’s ticket reference rules. For a visual change, upload a screenshot only when the repo's upload recipe (its `AGENTS.md` "Visual check" section) takes standalone captures, with the browser and port rules below; where the visual check makes one before and after comparison after the build, or the repo has no upload recipe, skip the visual capture. Skip the capture for a feature with no comparable old behaviour, a refactor or chore with no visible change, docs, a spike, or a bug that shows only in CI, after deploy or against an external service. The PR body's `## Before` shows it (§4c).

**A change that adds or touches a browser test (Playwright, Storybook, a DOM route test) follows `ob-ui-testing`**, its Done when list included.

**Browser test runs take the `cpu:browser` lease.** Run every local Storybook or Playwright command as `ob lease run cpu:browser -- <command>`, never bare: it waits for the machine-wide slot, so one browser run loads the desktop at a time, and it always releases it. Wrap the whole command that starts the browsers, a moon gate that includes an e2e task too. Your repo's `AGENTS.md` (`ob project rules`) lists its commands. CI is out of scope. Marketing sites are exempt and run them bare.

**Marketing copy is transcribed, never written.** The words on a marketing site (headlines, pitch, product claims, footer line, share card, meta description) change only through a ticket that carries copy the owner approved through `ob-marketing-copy`; transcribe that text word for word, and report a line that will not fit rather than editing it. Any other PR leaves a marketing site's copy as it is: when your feature needs new words there, ship without them and name the gap in your handoff.

**A dev server takes its port from `ob ports next` and binds the LAN.** The owner opens dev servers on a tablet and a phone, so a port
comes from the shared range, never a guess: `PORT=$(ob ports next -q --holder <builder id>)`, then start the server on `--host --port "$PORT" --strictPort` (bind `0.0.0.0`, on that port only; a server
on loopback shows as `loopback only` in `ob ports` and the tablet gets nothing, and without `--strictPort` Vite drifts to a port nobody leased). `ob ports` shows what is free, leased or listening; release with
`ob lease release port:<n> --holder <builder id>` when you are done. **Any dev server address you write (a message, the handoff, a PR, a note) is the
LAN URL `ob ports next` prints, `http://<lan-ip>:<port>`, never `localhost` or `127.0.0.1`.** Internal client endpoints and test `baseURL`s are not dev
server printouts and stay as they are. If the ufw rule for the range is missing, `ob ports` prints the one `sudo` line for the owner; never run it yourself.

**Context is compacted, not checkpointed.** Claude Code auto compaction keeps a builder under 200k, so you do not checkpoint or start a fresh thread for context.

**You are a T3 thread: there is no app to restart.** T3 Code is the only harness. `ob spinoff` resolves to the `t3` launcher, which opens a thread bound to the row's worktree on
the model the architect's **complexity score** picked (the builder range's route, `ob models get builder.<from>-<to>`, on the T3
project's own provider; `ob spinoff show <row>` prints both). If the job turns out bigger than its score (a
design call, a migration, a lease race the brief did not mention), say so and stamp `needs-human` rather
than pushing through; the architect re-dispatches at a higher `--complexity`. Priority determines queue order. Rate difficulty independently, including on urgent and critical tickets. A priority change alone never calls for a different model or effort. Keep the current thread and its settings. The owner steers you there. The old headless launcher and the drain
daemon are gone: `ob spinoff <ref>` opens your thread in the same invocation. The rules that used to guard the
release instance are moot. The general one stands: never kill or relaunch a process you did not start, and
never `ob lease release <resource> --force` a live holder.

## 2. COMMIT on your branch and record the build verdict

**Commit and push after every step.** Do not rebase on a schedule. Each step that leaves the tree working (a test passing, a self-contained change that builds, a pre-handoff review finding fixed) is its own commit, pushed to your branch at once (`git push -u origin HEAD` the first time, `git push` after), so the architect's conflict check (`git merge-tree` against `origin/<branch>`) and `ob spinoff overlap` see what you touch while you build, not only at handoff, and a pushed step survives a lost worktree or a compacted thread. Pushing early does not open the PR; that still waits for §4. Each subject is a Conventional Commit: on omnibus its scope is your ticket ref (`refactor(APP-12): split the upload loop`), and on every other repo, OmniSlash included, it is the area you changed with no ticket ref (`refactor(cli): split the upload loop`). Step commits carry no `State:` line. On omnibus the commit you hand off with carries it, and so does any commit you add after handoff (such as a PR review fix): the newest `State:` line is the one read. Everywhere else the verdict is on the row (§2).

You never merge, never push to `main` and never commit on it. **Never `git reset --soft main` or `commit-tree` onto `main` yourself**: that keeps your
stale tree and turns what `main` gained since your fork into your own diff, which is how one land once undid an earlier one. Leave your commits as they are;
the PR's GitHub squash merge folds them into one (except the rebase below). Stage with `git add -A` or explicit paths, **NEVER `git commit -am`**, which stages
only modified tracked files and silently drops new ones.

**Check before every push, including the first.** Follow `ob-land` step 3 before pushing, uploading visuals, opening a PR and handing off. Fetch the intended base (default main) or the open PR’s actual target and test the merge with `--merge-only`. Rebase only on a proven conflict and resolve by hand. Stop on unknown results and diagnose them. Lag and overlap alone never require rewriting, merging the target in or repeating valid checks on an unchanged head. A changed head needs fresh applicable evidence.

**Check for duplicate work before PR creation even on a clean head, and before any conflict rebase.** Use the refreshed intended base or the open PR’s actual target.

- Read what `origin/<base>` gained since your fork on the paths you touch (`git log --oneline <fork>..origin/<base> -- <paths>`),
  and search `origin/<base>` and open PRs for the same behaviour under another name.
- If the target already solves the same problem, or another change now owns that behaviour, **stop and say so**:
  `ob agent register --id <branch> --status blocked --note '<what already landed, with its SHA>'`. Do not rebase a second
  implementation onto it, and do not open a PR.
- Only after a rewrite, compare the old and new commit series with `git range-diff`. No behaviour you meant to keep may disappear,
  and no behaviour that already landed may come back.

**Pushing a rebased branch.** Record the remote head SHA **before** the rebase (`git rev-parse origin/<branch>`, or
your last push). Push with `git push --force-with-lease=<branch>:<that SHA>`, never a bare `--force`. If the lease fails,
someone pushed to your branch: fetch, look at what they pushed, and reassess before you overwrite it.

**Visual repos.** A repo with a visual check (the UISlash repo, for example) documents it in its `AGENTS.md` "Visual check" section. Read that section and follow
it, including any upload it asks for. The visual-review host and its token come from your own config or `ob secret get <name>`.

**Where the verdict goes, by repo kind.** One rule, stated once:

- **Private omnibus:** the final commit ends with a `State:` line and a `Gate:` line, and the PR body ends with the same two lines. `ob spinoff state` refuses an omnibus row.
- **Every other repo, OmniSlash included** (public, and every clean repo): nothing of the verdict goes in a commit or the PR. Record it on the row with `ob spinoff state <ticket> <landable|needs-human|blocked|partial> [--reason '<the question>'] [--gate '<gate result; review line>']`. The handoff, `ob spinoff gateable`, `ob spinoff show` and the readying note read it from there.

The words below (the four verdicts, the one-line reason, the gate line) are the same in both: on omnibus they are the `State:` and `Gate:` lines, everywhere else the verdict, `--reason` and `--gate` of `ob spinoff state`. A later fix after the handoff records the verdict again the same way.

Keep the reason to one short line (about 100 characters) and put results and review tallies in the gate field. On omnibus use separate `Look at:` and `Run:` lines for files and commands. The following examples use omnibus syntax. Elsewhere use the corresponding row fields.

- `State: landable`: every Done when item met, gate green, mergeable as-is. Put the gate result on the `Gate:` line.
- `State: needs-human: <what to decide or look at>`: built and gated, but the human must judge it (feel, wording,
  anything visual). Write the reason as the question the owner answers, not as a status report: `is the empty-state wording
  right?`, never `judge home` or `added the band; gate green`. If you can decide it yourself, decide it and do not park. Shown as `🙋 needs you: <reason>`. While today's planning thread is live, send the question there with `t3_thread_send` and do not ask it in your thread (`skills/ob-ask-one-by-one`). Otherwise, when you put the question to the owner in your thread, ask it with the question tool (`AskUserQuestion`), never as plain text in your final message (`skills/ob-ask-one-by-one`; a Gemini model asks in plain text, one numbered question at a time). Also `--status needs-human`, which marks your thread title `🙋`; once the owner has replied, your first act is `ob agent register --id <branch> --status working` to clear it.
  Never put a step only the owner can do in a `needs-human` reason; it comes before the verdict (§0). A reason naming a step already done keeps telling the owner, through `🙋 needs you`, to do it again.
- `State: blocked: <what decision or access, from whom>`: stopped and cannot proceed. Shown as `⛔ blocked on: <reason>`.
  Also `--status blocked`.
- `State: partial: <what is missing>`: some criteria met, others not. Shown as `🧩 missing: <reason>`. Stay
  `--status working` unless you are parked on the owner (`needs-human`).

Use `<type>(<area>): <subject>` with the ticket ref as scope only on omnibus. Never use a bare internal item number. Choose the matching type from `feat fix docs chore refactor test perf build ci style revert`. Add `!` before the colon for a breaking change.

## 3. Gate via moon (report each)
This is a moon workspace, run the gate through moon, not raw ad-hoc commands. **CI covers typecheck and test:**
`ci.yml`'s `gate` job runs `ob gate run` (the repo's `gate.json`, OS-210) on your PR head; run the same command locally, and a second run at the same commit is a cache hit. A green `gate` on the current head
SHA is the gate for those two. Run them locally while you build as your own feedback; they are not a second required
pass before the handoff, and you do not re-run them after the rebase. Follow §4d for CI. Handoff checks HEAD against the PR and refuses pending or failing checks. A pending PixelSlash review is named as owed and a failed one blocks. Record any genuinely unreadable CI under §4d. Run and report the remaining applicable checks.
- `ob` still loads (the on-PATH `ob` runs this source; try `ob next`).
- `bunx moon run <project>:typecheck` and `bunx moon run <project>:test` while you build (feedback; CI gates the PR head).
- `bunx moon run cli-db:test` run TWICE for anything touching the DB, the second with `--force` (otherwise it is a cache hit): CI runs it once, so the second run is the flake check.
- **A flaky test is reported, never rerun past: a flaky test becomes the highest priority in its project.**
  A test that fails and then passes on the same code, locally or in CI, in your change or not: stop and tell the architect
  in the readying note and your thread (`flaky: <test> <run id or command>; <the failing output>`). Do not rerun until green
  and hand off as if nothing happened, and do not retry, raise a timeout, skip or quarantine it to get past it. If the flake
  is in your own change, fix its cause from a reproduction before the handoff. The architect tickets an unrelated one at
  priority `flake` (its own level, between urgent and high).
- **A load-only failure is not a flake.** If the test failed while other work had the machine
  overloaded (check `uptime`: a load average far above `nproc`) and passes once the load is back to normal, it is not a
  flake: do not report it as one or chase it. Say in the handoff that it failed under load and passed at normal load, with
  the load average you saw. A test that also fails at normal load is a flake, reported as above.
- **A flake is reproduced by starving only the test, never the machine.** Do not start a machine-wide
  load generator (busy loops, `stress`, a burner script): the desktop is shared with every other builder, and once one
  flake builder's 24 busy loops drove the load average to 85, slowing every build and falsifying the other reproductions. Run
  every test and reproduction in an isolated box with dedicated CPUs and memory and no swap, so it can loop a test without
  touching anyone else. To starve the test further, pin it to fewer of the box's CPUs with `taskset` (and never start a
  process from inside the box in a way that leaves it, such as `systemd-run --user`). Inside the box no lease is needed and there is
  no time cap: no `ob lease run cpu:browser`, no 10 minute limit, loop the test for as long as it takes to fail.
  The box is what keeps it off everyone else. Only one flake fix runs on the machine at a time: `ob spinoff` took `flake:slot` for you when it launched a `flake` ticket, your `ob agent heartbeat` keeps it alive, and your handoff releases it. Name the
  command that reproduced it in the handoff. Flake reproduction on the MacBook is off under an owner rule until the owner lifts it. When it is lifted, a macOS reproduction runs as `ssh -tt <mac host alias> ~/.local/bin/mac-flake-box [--load N] -- <command>` (the script is `skills/ob-spinoff/mac-flake-box`; its load and the command end with it, however it ends), never with `yes`, busy loops or `stress` started by hand. **ob checks a machine hold:** while `ob flake hold <machine>` holds a machine, a flake dispatch, a claim, a send-back or resume and a `flake:slot` take there exit 1 and name the rule, and your launch prompt names each hold. Do not run, loop or load anything on a held machine, by ssh or otherwise. Set and lift a hold only on the owner's word (`ob flake hold`, `ob flake lift`); `ob flake holds` lists them.
- A PixelSlash failure (the visual upload or capture, its check or review, the review server, a hang or wrong verdict), in
  any repo: do not work around it. File it at once, `ob add "<what failed>" --project pixelslash --priority urgent --tag
  pixelslash-failure --body "<repo, PR, run id or command, output>"`, and name the new ref in your thread and readying note
  (`pixelslash: <ref> <what failed>`). Your architect tells the PixelSlash architect (`skills/ob-architect`).
- `bunx moon run <app>:build` green for an app change (dashboard/etc.).
- the 097 migration fingerprint snapshot (`platform/cli-db/test/db-migration.e2e.test.ts`) changed ONLY as a reviewed
  ADDITIVE diff (columns/tables added, none altered or dropped), or not at all.
- any CLI change updates the docs in the SAME change: `ob --help` (the HELP string in `apps/cli/src/cli.ts`,
  every HANDLERS command must appear) AND the CLI docs (`apps/cli/docs/commands.md` for a command, `apps/cli/docs/guide.md` for how it fits).
- **ob-skeptical-review** before a `landable` verdict: run `OB_REVIEW_DIFF_BASE=<checked-target-sha> ob review run <ticket>` from the worktree and keep that target for the rebuttal (round 1 is one read-only reader, and it adds one more
  only when round 1 calls for it; not `delegate_task`, which cannot choose a tool profile). The readers come from the ones the owner picked for your row's complexity range: `ob review readers --complexity <n> -q` (n is the `complexity N/10` that `ob spinoff show` prints), set on the dashboard; a row with no score reads as 5. Never assume a reader or range from memory (OS-238). `deepseek` and `luna` are retired (OS-206) and refused. None is told what the others found. Readers presume every changed line is wrong and report
  `wrong` (a bug, with the failure), `stupid` or `overboard`: fix wrong, cut or justify the rest. Not nits. A secondary leg the builder itself ran is skipped (`+ <leg>: skipped (builder)`); the required leg (the first leg `ob review readers --complexity <n> -q` prints, ob-skeptical-review's Skip rule) is never skipped for independence. A failed
  secondary leg is reported, never blocking. A paid leg that fails because the account is out of credits (its stderr carries `review-leg: <leg>: out of credits on every reader tried`) is
  `skipped (no credits)` and owes nothing (ob-skeptical-review's Out of credits rule). An unavailable leg is never stood in for by its configured `fallback`, another model or a hand-run pass (ob-skeptical-review, A leg unavailable; the required and secondary legs are defined under its Skip rule): when the required leg or every leg failed, wait for the reader and run the review again; a failed secondary leg is reported failed with its reason and does not block the land. Report each leg separately: `skeptical-review: N cut, 0 open (<leg>: <n>, ...)`, naming each leg as `ob review readers` names it. From round 2, run
  `OB_REVIEW_DIFF_BASE=<checked-target-sha> ob review run <ticket> --answers <file>` with a `fixed` or `rebutted` answer to each finding; a `rejected` answer keeps the finding open
  (ob-skeptical-review, the rebuttal pass).
Report each gate result: `ob agent register --id <branch> --status readying --note "moon typecheck clean; cli:test 1040 pass x2; migration fingerprint additive"`.
Registration updates the sidebar. Only §4d sends the readying note to the gating seat. Include gate results, the exact review line (`skeptical-review: N cut, 0 open` with leg counts), live proof and remaining deployment checks on one semicolon-separated line. The row verdict in §2 remains authoritative outside omnibus.

## 4. Finish sequence: the single completion path
Once the build is committed, finish in this order. It is the only normal completion path; do not improvise another.

- **(a) Record the verdict** (§2): on omnibus the final commit ends in `State:`; on every other repo, OmniSlash included, run `ob spinoff state`.
- **(b) Register the gate facts** as the payload (§3): `ob agent register --id <branch> --status readying --note '<gate facts; review line>'`
  for landable. Use `--status needs-human` for needs-human, `--status blocked` for blocked and `--status working` for partial unless parked on the owner, when you retain `--status needs-human` (§2).
  The `--note` on `needs-human` is the same question as the verdict's reason, not a progress report.
- **(c) Open the PR: load `ob-land` and follow its builder steps (1 to 3, 4a) up to `gh pr create`.** Check the target as above, run the full land guard with `--target <base> --subject <title>`, push normally if needed and run `gh pr create --base <base>`. On a T3 thread register it with
  `link_pull_request` unless T3 already linked it. Apply the T3 thread title rule below before waiting for checks. Outside T3 the shell wait (`pr-wait`, §4d) moves the row to phase `pr_ci` itself, and again after every later push, so the dashboard shows it waiting on CI (a sent-back row stays in `updating_pr`). `blocked` / `partial`: no PR.
  - **T3 thread title.** On T3, as soon as you open, take over or resume work on a linked PR (including a draft or spike report), use the PR for this checkout’s repository and head branch. Read the current builder thread’s title with `t3_thread_list` immediately before renaming. Match the current thread ID. If the PR or thread is ambiguous or the read fails, report it and continue the checks without renaming.
    - Use `<ticket ref> · #<PR number> · <task description>`, for example `APP-123 · #34 · Fix the date picker`. Keep the full ticket ref including its project prefix and the existing description. For missing parts use the ticket ref and title from `ob show`. Preserve any status markers before the ref. Replace a previous PR number in that slot. Skip an identical title.
    - Call `t3_thread_update` with action `rename` and the new title, omitting `threadId` to target this thread. If it fails, report it and continue the checks. This changes only the T3 sidebar.
  - **Title.** The title is the squash subject: a Conventional Commit (scoped by the ticket ref on omnibus, by the area everywhere else, see below) that says **why the change
    matters**, not what it touches. `fix(worktree): new-worktree default was ignored on existing worktrees` (`fix(<KEY>-1234): …` on omnibus), not
    `fix(worktree): remove buildContextualThreadOptions`. Use the type that fits the whole change, not the type of a later `test` or fixup commit.
  - **Body.** When the gating seat squash-merges, the PR body becomes the commit body on `main` (see `ob-land`). Use ASD-STE100 Simplified Technical English for the prose. Keep technical terms and quote safe command output verbatim. Use active voice, simple tenses, one word for one meaning, plain common words, and sentences under 25 words. Use none of the AI tells listed in `ob-marketing-copy` (AI tells). Write it in these parts, in this order:
    1. **An opening paragraph, no heading:** the problem in the user's terms, from the ticket's brief.
    2. **`## What changed`:** the change in plain language, a few sentences or short bullets about what the code now does differently and why that fixes the problem. Never a list of files, functions or other code names: the diff already shows those. Name a rejected option only when there was a real design choice.
    3. **`## Before`:** what the user or the system saw before the change, on one real case: a short command excerpt and its output, a number, or a screenshot URL. Use the case you captured before you edited the implementation (§1). If you did not capture one, use the ticket's reproduction or describe the old behaviour in words. Never invent output. Never undo your edits, stash, revert, check out an older file or commit, or add a worktree to make one.
    4. **`## After`:** the same case after the change, so a reader compares the two directly. When you can run the new behaviour locally, After shows a real case of it (command output, a number, or a screenshot URL), also when Before is in words.
    5. **`## Testing`:** what you ran while building and in §3's local checks, with the results in plain words. Where CI gates the PR head (§3, waited on in §4d), do not run typecheck or tests again for this section. In a repo with no CI, report the local gate you ran. When no local check ran (a spike's doc PR, a docs-only edit that CI gates), say so. Name pending CI checks as pending. End with the check after deploy (§0), if there is one.

    For a feature with no comparable old behaviour, Before says in one sentence what the user could not do, or the workaround, and After shows the new feature working. A change with no visible behaviour (a refactor, a chore, docs) says in one sentence each what a reader of the code or the doc saw before and sees after. A new doc or spike report says in one sentence each what was unknown or undocumented before, and what the doc establishes. A behaviour that runs only against an external service, in CI or after deploy (§0) is described in words in After, and `## Testing` names the CI check or the check after deploy.
    A screenshot goes in only as a URL that the repo's visual check or upload recipe gives, never a local path or a PNG committed for the PR. Without one, describe the visual difference in words. Where the repo makes separate captures, put the Before URL in Before (when you captured one) and the After URL in After. Where its visual check makes one before and after comparison URL, describe the old look in words in Before and put the comparison URL in After. When that URL comes from CI after `gh pr create`, describe the change in words and add the URL if available before handoff. Do not wait for a visual review to obtain it. After a CI fix or a send-back that changes the output or the checks, update every affected section before you hand off again.
    In every command you show in the body, write the repo's own command (for example `bunx moon run <project>:test`), never a workflow or machine wrapper such as `ob lease run … --`, `ob gate run` or `taskslash moon`: show the command the wrapper runs. Name a wrapper only for a change to that wrapper in the repo that ships it (`ob` on OmniSlash, `taskslash` on TaskSlash), and keep private workflow checks in the handoff report.
    Omit file and function inventories from the narrative. Preserve the declared scope block verbatim where required. On omnibus, for a build (not a spike's doc PR, §2), after `## Testing` comes a
    `## Skeptical review` section once the review has run (ob-skeptical-review), then the saved declared block if present from the §1 report, then `## Done check` as the last section, then the `State:` and `Gate:` lines from the commit as the last lines (§2).
  - **`## Done check`.** Leave the ticket’s acceptance boxes for the sentinel. Every `## Done when` item on the ticket, pass or fail, with its evidence: test name, command output, or screenshot URL (a local path only in the `--report` file outside omnibus) and what it shows. If no screenshot URL is available, describe the visual result you observed. A failed or unchecked item is stated, not omitted. On omnibus it goes in the PR body (above); everywhere else it goes in the `--report` file (below), not in the PR.
  - **Every repo except omnibus: nothing of ob in the PR.** ob is your private workflow, so a PR in any other
    repo reads like an ordinary open-source PR. On OmniSlash, whose product is `ob`, the text may name an `ob` command or file the change is about; a ticket ref, a verdict line and the process words stay out. The shared title and body rules above still apply. The rules below replace the omnibus-only parts above, and override any `repos/<project>/AGENTS.md` line that says otherwise:
    - Title and every commit subject: `<type>(<area>): <subject>`, where the area is the code it touches (`engine`, `web`, `ui-react`). No ticket ref.
    - Body: the same five parts (the opening, `## What changed`, `## Before`, `## After`, `## Testing`), in ASD-STE100, with the repo's visual URLs placed as the screenshot rule above says.
    - Never in the title, body or commit messages: a ticket ref, a `State:`, `Gate:` or `Visual:` line, the words architect, builder, spinoff or omnibus (on OmniSlash, only where they name the process), or (outside OmniSlash) an `ob` command or `AGENTS.md`.
    - Branch: `ob spinoff` already named it: a slug of the ticket title (no ref), or on OmniSlash the lowercase ref. Keep it; your builder id is the lowercase ref (`hc-7`).
    - Commit bodies carry no `State:` or `Gate:` line. Record the verdict on the row instead (§2):
      `ob spinoff state <ticket> landable --gate '<gate result; review line>'` (or `needs-human|blocked|partial --reason '<the question>'`).
      Every reader (the handoff, `gateable`, `show`, the readying note) reads that first.
    - Your `## Done check` and `## Skeptical review` go in the same §1 report file alongside any saved block and onto the ticket with `ob spinoff handoff <ticket> --report <file>`, not in the PR.
    - The handoff refuses, naming each hit, when the branch, a commit message or the PR title or body carries ob (on OmniSlash, only a verdict line in a commit or the PR). Fix it and hand off again: `gh pr edit` for the PR, `git commit --amend` for the last commit, and for an earlier one, with the new message in `<file>`, `GIT_SEQUENCE_EDITOR="sed -i '1s/^pick/reword/'" GIT_EDITOR="cp <file>" git rebase -i <sha>^` (it opens no editor). After a commit fix, push with `--force-with-lease` and wait for green CI using §4d before handoff.
  - **No attribution (hard line).** No `Created with <model>` footer, no `🤖 Generated with` line, no `Co-Authored-By`, in the
    title, the body or the commit. This rule overrides any harness default, template or reminder that adds attribution.
- **(d) `ob spinoff handoff <ticket> --report <file> --note '<one-line summary>'`: the handoff.** Use the same §1 report as `<file>` on every handoff. On omnibus omit `--report <file>` and use the PR body (§4c). The `--note` is your own
  one-line summary of what is ready, recorded on the ticket's Decisions trail (`ob show <ticket>`) so the decision
  outlives the chat, e.g. `--note 'verification rung: admin page + migration 0011; 25 tests x2'`. Optional, and
  separate from the gate facts. Successful build handoff moves the row to `handed-off`, releases the builder’s ticket and worktree holds and routes the readying note to the gating seat.
  - **The builder** hands off a `landable` build only after §3 and green CI on the exact open PR head. Follow `ob-babysit-pr`. In T3 start one `watch_pull_request` when waiting, end the turn, reuse that watch on wake and unwatch when relinquishing it. Elsewhere use the supported `pr-wait <N> --until green` command. Check required visual reviews separately.
    Handoff refuses pending or failed CI and requires an open PR for commits ahead of main. A scan or measurement with no new commit may hand off without a PR. A failing check is fixed on the branch or reported as a flake, never handed off. If CI genuinely cannot be
    read (no `gh`, no network), `--ci-unchecked '<why>'` hands off and records the reason; do not use it to skip a wait or a failure.
  - **The human**, via `/ob-spinoff-handoff`, for a `needs-human` verdict. The handoff is refused without `--owner-yes`, which says the owner said yes to this build; never pass it on your own. A yes relayed by today's planning thread counts when it passes the check in `skills/ob-ask-one-by-one`: you then run the handoff yourself. Such a yes counts only when the question asked to hand off this build, so ask that, with the PR open and green. Outside omnibus, give the absolute report path in the closing message and tell the human to pass that same file with `--report <file>` on the handoff.
  - Not for a `blocked`, `partial` or missing verdict. Those stop at (b) with the matching `--status` and wait.
  - **Whoever built the work rates its tier** on that handoff: add `--tier-fit <lower|right|higher> --tier-fit-why '<one line>'`. Be candid; the architect uses this to route future tickets to cheaper models, and overstating difficulty wastes money.
    - `lower`: a cheaper tier would have done it cleanly.
    - `right`: the tier fit the job.
    - `higher`: you struggled, needed retries, or guessed at something the tier should have handled.
    The why is one line, e.g. `--tier-fit lower --tier-fit-why 'a rename across three files; no design judgment'`. Do not rate up to look thorough.
- **(e) Stop.** Hand off with the PR URL and end your turn. **You never run `gh pr merge`, `ob deploy run` or
  `ob close`**, whatever `ob-land` or an older note says, and not even on a green gate: the gating seat gates the PR head (plus
  any visual gate the repo requires), merges it, deploys and closes. `needs-human` also stops after (c) and waits for the
  human's handoff, or for a relayed yes that passes the check in `skills/ob-ask-one-by-one`. A gating seat message asking for a fix (a failing UI-review check) is yours to
  do on the branch: fix, re-gate, push, and hand off again. A PR that conflicts with its target after the handoff is
  the gating thread's to update when it needs it; you do not rebase it again.
  **A send-back.** `ob spinoff sendback` returns the row to `building` and removes it from `ob spinoff gateable`. Read the request, make a new commit, re-gate, push and refresh affected PR sections per §4c. Record the verdict again, refresh the readying note under §4b and repeat §4d after green CI. Notifications use the head SHA, so a repeated handoff on the same commit can be silent even when queued.

If `ob spinoff handoff` refuses (dirty worktree, no worktree, already landed), it has handed off nothing: read the reason it
prints, fix it, and run it again. Do not work around the guard.

**Keep the closing message short and plain.** When you need the owner, follow [owner questions](owner.md) before replying. Otherwise include the gate result and PR URL when available.

- **First line: done or not, and whether the owner must act.**
- **Unmerged is not live.** While the PR is unmerged, say it is ready to merge, never that it is live. If a server, DNS or account change (§0) already runs before the merge, say what runs now and what still waits on the merge.
- **Then what changed for whoever uses it, in a sentence or two,** and why to trust it (it passed, how a fix was proven). No headings, no bullet lists of results, no test counts, file names or run-by-run detail.
- **Only what the owner would want to know:** a real catch from the review, a reviewer that did not run, a deviation from the brief (see [owner questions](owner.md)).
- Keep details in the ticket and the permitted PR sections.

## 5. Not high-confidence -> stop

If gates fail, the spec is unclear or the approach is shaky, leave the worktree intact and report what remains. Follow §2 for the verdict and matching status. Use §0 for owner-only steps before a verdict. Never report incomplete work as done.
