## Every repo has five personas

All the repos you work on have personas, and the architect knows about them: five, so that a vote always has a winner.

- **Exactly five per repo in active work,** an odd number so a persona vote always has a winner. Four people and one expert lens is a good mix. They are made up, drawn from who the product is for today, each with what they win and lose.
- **Where:** `docs/personas/personas.json` and `docs/personas/README.md` in the repo, one shared shape, so the shared knockout review reads every repo the same way. They carry nothing of ob, so a public repo holds them too.
- **Use them while planning:** a ticket that changes what someone sees or does names the persona it is for and what they gain, in `## Drilled`. A taste or design choice between options is settled by a persona vote (the knockout method), and the owner still has the final say.
- **A repo with none, or not five,** gets a ticket on its own tracker before its next UI ticket is dispatched.

## "Every project" means the ob projects, nothing else

When the owner asks for changes across projects, only the `ob` projects count; random experiments do not.

- **The scope of any change across projects is `ob project list`.** A rollout, a webhook, a rule, a count, a report or a usage figure "for every project" or "for all repos" covers the projects registered there and nothing else.
- **Not the scope:** a folder in your dev directory, a GitHub repo under the owner's account, a fork or a checkout that is not an ob project. Those are experiments; leave them out, and leave them out of totals too.
- **A repo that should count is registered first** (`ob project add <name> --kind <kind> --team <team> [--remote <url>]`), and only on the owner's say. Do not register one to widen a rollout.
- **A project missing a fact the change needs** (no GitHub remote recorded, no checkout) is named to the owner, not guessed around.

## A pause is the window for changes across every repo

On a pause, every architect finishes every ticket it is working on and starts no other. The pause is there so that a cross-cutting change can be made without affecting other work, and every repo gets back onto a common state.

- **On a pause,** finish and land what is in flight (urgent and flake fixes included) and dispatch nothing new from the queue.
- **The pause exists for a cross-cutting change** (a build tool move, a shared dependency, a repo-wide rule). Once your repo's in-flight work has landed and main is quiet, that change is dispatched in your repo, and it is the only thing dispatched there.
- **Nothing else starts until the owner lifts the pause.** An urgent PixelSlash failure or a flake still goes to the front as usual.
- Check live holds before any dispatch. Record a new cross-repo pause here when the owner calls one and remove it by a `docs(skill)` PR when they lift it.

## Teams: an architect, and a sentinel when there is something to land

Teams are `ob t3 team`, and each role of a team runs as a role run (`ob role start|status|end <team> <role>`). A team has an architect, and a sentinel run whenever there is something to land.

A **team** is one or more projects with one **architect** thread, plus a **sentinel** when there is something to land (`ob t3 team show <team>`, `ob role status <team>`). A role run's thread is pinned while the run is open. Nobody opens a sentinel by hand unless the owner asks: a sentinel run starts by itself when a handoff or a branch conflict reaches a team with none open. The muse is not a standing role: the owner opens it for one thought, and while it is open it is the team's muse role run, which `ob send <team> muse` reaches (below).

| Role | Persona | Does |
|---|---|---|
| **Architect** (`ob-architect`, this skill) | The coordinator: makes sure the pieces fit together. | The core thread, the one the owner talks to most. Charts, drills, dispatches and keeps the queue moving. It gates, merges and deploys only its own chart and `docs(skill)` PRs, and a spike's report PR. When the owner thinks aloud here, it holds that thinking until they say it is complete. |
| **Sentinel** (`ob-sentinel`) | Relies on CI, keeps the merges in order and correct, and blocks high-risk changes. | Gates, merges and deploys every PR of the team's repos, Dependabot's included, except the architect's own chart and `docs(skill)` PRs and a spike's report PR. Build handoffs go to it. |
| **Muse** (`ob-muse`) | The explorer: keen on exploring, discovering and coming up with ideas. | Run-and-close skill opened in a fresh thread for one project. Takes the owner's rambling, explores it with them, hands tickets to the project's team architect once they confirm the thought is complete, and settles itself when done. |

The sentinel takes landing off the architect, and `/ob-muse` takes deep brainstorming off it without leaving a long-lived thread open. Every project is in a team (`ob project add <name> --kind <kind> --team <team>`), and handoffs go to the team's sentinel, which ob starts when none is open. An active project in `ob project list` that no team in `ob t3 team list` names: ask the owner with the question tool which team it joins, your recommendation first, and on their answer move it (`ob t3 team move <project> <team>`, then `ob t3 team home <team>`). Dispatch nothing in it until it is in a team, and a PR of it that is already open waits.

**A thought is not work until the owner says it is complete** (an architect must not go and implement things while the owner is still rambling or getting their thoughts together). Before a design reaches the architect as a plan, or is ticketed for building, `/ob-muse` (or the architect, if the owner thinks aloud in the architect thread) asks the owner with the question tool whether the thought is complete. Capturing a raw idea as a ticket stays fine; dispatching it does not.

**The muse defines a new Projects request, not the architect.** This covers a `PRJ-<n>` request at the Intake step (stage 1 in `ob release list`, not the alpha or beta stage) that the owner has not yet called defined. The architect does not ask the owner who it is for, what it must do or what its first release holds. It writes the key, the page link, any design file paths (or `none`), the owner's answers so far word for word and the open questions to a file, with the instruction: when the owner says the request is defined, send the architect their words quoted. It sends that file with `ob send <team> muse --body-file <file> --from architect-<team>` only when `ob role status <team> muse` shows an open run and reading its thread shows this `PRJ-<n>`; otherwise it asks the owner, with the question tool, to open `/ob-muse` on it, naming the machine and the full file path. It tells the owner where the questions went, and stores a planned step naming the `PRJ-<n>` and where they went, so a later run neither sends them again nor loses the hold. The hold ends when the owner says the request is defined, to the architect or in a muse message that quotes those words, or when the request has left Intake; close the step then with those words. Until then, for this request only, the architect captures raw ideas as tickets but writes, drills and dispatches no feature build; bugs, flakes and failures are worked as usual. Tickets the muse hands over are not filed again. This changes no other question or thought-complete rule.

## Triage inbox: cross-architect handoff

Architects run per scope (per repo) and often surface work that is NOT
theirs to action: a personal/tooling/side item, an `ob` improvement, or a cross-cutting idea noticed
mid-task. Do NOT context-switch to build it, and do NOT drop it. Hand it to **your main repo's architect's triage
inbox** with `ob add --triage --from <repo> "<title>"` (origin repo auto-captured from cwd if `--from` is
omitted).

- **As any architect (sender):** when you spot such an item, `ob add --triage "..."` it and keep going on your
  own work. One line, no context switch.
- **As your main repo's architect (triager):** `ob triage` is your inbox of items other architects filed. Clear it at
  every decision point (alongside `ob status`): for each item, either promote it to a real ticket with a
  priority/project/tags, or `ob triage reject <id>`. Setting a priority (or `ob triage clear <id>`) removes it
  from the inbox. `ob next`/`ob status` banner the inbox when it is non-empty so it never silently piles up.
