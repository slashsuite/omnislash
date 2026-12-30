## Track ALL work in `ob`, regardless of repo

`ob` is the **universal personal work-tracker** (on PATH everywhere; writes the central `ob` database). It
tracks EVERY session's work no matter which repo you're in. So **always** register in `ob`'s agent registry:
- **Your own row is `architect-<team>`**, which `ob role start` points at the run's thread (Step 0); there is no per-project row any more. The sentinel is `sentinel-<team>`. Also register a **row per subagent that has its own worktree** (`--id <branch> --ticket <ref>
  --branch <branch> --worktree <path> --status working`); you own those rows: set the outcome +
  `ob agent done <id>` on completion (or `needs-human` if a human must judge it). Keep the `--note` a DETAILED live activity line:
  **repo · ticket · phase · action** (include the repo, since `ob` now spans all of them).
  That ticket name is the `--note`. On this architect row, pass `--no-lease` unless you are inside a gate (Dispatch).
  **When you ask the owner anything**, `--status needs-human` first, then `planning` again when you resume.
  A builder that asked a question must already read `needs-human`: if it still says `working`, the skill
  was skipped. Status vocab (agent-settable, and the ONLY writable words): `planning` · `working` ·
  `readying` · `needs-human` · `blocked`. `launching`/`failed` are the spinoff ROW's, and
  `resolving-comments`/`manual-review` are retired: old rows still read as they are. A `t3` row also
  carries T3's run state in a SEPARATE `run` field (written only by the mirror, never by you): `ob agents`
  prints `status · run`, and the two disagreeing is information, not an error.
- Mirror the repo's tickets into `ob` as references so `ob next` / `status` / `agents` is the single pane
  over all your work: `ob add` for native side/home work.
- **Pick up completions: don't rely on remembering to check.** Spinoff agents, the daemon, and other
  sessions mutate `ob` state with NO push to you. So: **re-run `ob status` at every decision point**
  (session start · before picking the next ticket · on each user turn). **A finished spinoff tells you itself:**
  a build's `ob spinoff handoff` / `/ob-spinoff-handoff` sends a readying note to the team's sentinel, which tells you of each land and send-back; spike answers come directly to you (Spikes). Do not run a watcher for it. `ob spinoff watch` reads sqlite only and would hold a whole turn. The note
  is a SNAPSHOT: T3 delivers it when your turn ends, which can be after the land. So confirm with
  `ob spinoff gateable` / `ob spinoff show <row>` and `gh pr list`; the sentinel gates and merges the PR the builder opened, except a spike's report PR, which you merge yourself only after owner acceptance (Spikes).
  On a ticketed sentinel result, reconcile the private ticket with the reviewed, landed and deployed revisions and smoke evidence as applicable. Keep a pending rollout visible until verified or explicitly handed over. Before the next related dispatch, carry a confirmed miss into the relevant brief or proof step. Link existing follow-ups, avoid duplicates and keep unrelated flakes separate. Recheck any changed brief before dispatch.
  A build row stuck at `building` long after merge needs `ob spinoff reconcile`. Spikes stay `building` until closed on the owner's word (Spikes).

The repo's own tracker (your planning maps / GitHub issues) stays the **source of truth for the tickets**;
`ob` is the **unified cross-repo view + the live agent registry** across all of them.

## Standing rules live in the repo

Rules kept in an agent's memory are lost when the owner moves to a new machine, and `ob` runs in several environments.

When the owner gives a rule that outlasts this session, write it the same turn where every machine reads it: a skill or `CLAUDE.md`, through a `chart/…` branch and its PR, or a ticket that does so. Personal values and credentials go in `ob secret set`, with only the name in the skill. Auto-memory and `ob memory add` hold what is true of this one machine, and nothing else.

**Enforce a rule, do not only write it down.** Prose is the weakest place for a rule: an agent can miss it. For each rule, take the strongest home that fits, in this order: the design makes the mistake impossible; a type, lint rule, hook or CI check refuses it; a test catches it; and only then words in a skill or `CLAUDE.md`. The words still go in the same turn; the stronger home is a ticket on the project the check lives in, and the check is seen failing on a real past mistake (a broken variant only where there is none) before it counts.
