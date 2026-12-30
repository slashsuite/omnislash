# Jasper — the OmniSlash CLI

Run `jasper --help` or `ob --help`. Both names share one client, configuration and tracker.

Jasper is a personal command-center for everything you're working on: a single, prioritized
worklist across side projects, home, admin, and learning, backed by Postgres by default, with a
local SQLite file as the opt-in, fully scriptable (`--json` / `-q`), and grown over time into four cooperating layers.

Core tracking is zero-network. On top of it sit read-only **source connectors** (Gmail /
Calendar / WhatsApp), an agent **coordination** layer (leases, the agent registry, spinoffs), and
an **automation** layer (a daemon that runs on launchd on macOS and on a systemd user timer on Linux, a live dashboard, and off-machine backup).

## Documentation

- [Guide](docs/guide.md): how `ob` fits together (the layers, the daemon jobs), the global conventions
  (database location, the client/server split, the API), common workflows, configuration, and how to
  install, develop and test it.
- [Command reference](docs/commands.md): every command and its flags, command plugins, and the ob API surface.
- [Changelog](CHANGELOG.md): the migrations and decisions behind today's behaviour.

`ob --help` gives the compact command overview; `ob <command> [subcommand] --help` and `ob help environment`
provide focused reference pages.

## Choosing a builder's model for one dispatch

`ob spinoff <ticket>` picks the builder's model from the `--complexity` score and the active models
profile. Two flags override that for one dispatch, without switching the profile:

- `--model <[provider:]model>` runs this row on the named model (a bare id on the T3 project's own
  provider, `claudeAgent:claude-haiku-5-5` on a named one). The row still records its complexity and tier.
  An urgent ticket keeps the named model, although its score is still raised to 7. A `--model` dispatch
  runs no model trial.
- `--effort low|medium|high|xhigh|max` runs it at that reasoning effort. Opus above its default effort
  also needs `--opus-high '<the owner's ask>'`.

An unknown model, a provider T3 does not advertise or reports unusable, or an effort the model does not
take is refused by name before any row is written. `ob spinoff queue` checks only the Opus-high rule against
the named model, and the launch refuses the rest. `ob spinoff show <row>` prints the model and effort
the launch ran on. See [Command reference](docs/commands.md) for the full rules.

## Who dispatched a spinoff, and where its handoff note goes

A spinoff row records who dispatched it and the T3 thread it was dispatched from. The thread comes from
`T3CODE_THREAD_ID` on the machine that queued it, and is empty outside a T3 thread. The user is set only
by the API server, from the scoped token the request came with; the admin token and a local dispatch
record no user, and a user named in the request body is ignored. Both are written when the row is
inserted: a second dispatch onto a live row, a send-back or a reopen leaves them as they are, and a new
row after a finished one takes the new dispatcher's.

A scoped token may name only a thread bound to it, with
`ob api-token add <user> --project <p> --thread <id>[,<id>...]`, or the builder thread of one of its user's own
launched spinoffs (live or archived). Any other thread, one the server has never seen included, is refused with
403 and nothing is queued; a dispatch that names no thread is not checked. A thread the token's own list binds
outranks another scoped user's claim on it (their spinoff, its builder thread, or a T3 agent row's session), since
the binding is the server owner's word. It is still refused when it is bound to another user's token, recorded on
a spinoff the owner (the admin token) dispatched, live or archived, or a team role run's thread. A builder thread
that is not bound is refused for any of those claims, and as a T3 agent's thread (an architect, sentinel or muse)
that is not one of the user's own builder threads.

A scoped token lists (`POST /spinoffs/launchable`), claims and stamps (`POST /spinoffs/stamp`) only the rows its own
user dispatched, and the `t3_thread_id` and
`session_id` it records are checked the same way, with or without a `launcher` in the body. A scoped stamp with
outcome `failed` records no builder thread (so `spinoff cleanup` cannot hold its worktree on that thread; the lease,
live row, in-use and dirty checks still apply), and only a launched row (launched, ready for gate or merged) counts as
its user's builder thread. A scoped `POST /agents` that names a `session_id` is checked the same way, so a user
cannot record another user's thread as their own, and neither it nor a stamp may change or finish an existing T3
agent whose session is not the user's (recorded on one of their rows or bound to their token). Landing, retiring or
ending a spike row finishes its builder agent only when that agent is not a T3 agent in a thread the row never
recorded. The server cannot ask T3 who owns a thread, so a thread it has
never seen is taken as the builder thread of the first user to stamp it onto their own launched row; binding each
user's threads with `--thread` closes that. A role run is opened and its `thread_id` set only with the admin
token: `POST /teams/:name/runs` and a `thread_id` in `POST /teams/:name/runs/:id` are refused from a scoped
token, so a scoped `ob role start` fails before it launches a thread. The CLI prints the server's reason for a
403, and falls back to its token hint only when the server gave none.

`ob spinoff handoff` sends the readying note of a row a user dispatched straight to that user's thread,
with one retry, and stores nothing in the team's inbox. A row with a user and no thread is not told
anyone: the handoff records `no dispatcher thread` as the row's note failure, and the note never falls
back to the team's sentinel. A row with no user goes to the team's sentinel as before. When the ticket
lands, `ob close` withdraws a note still queued from the thread it was sent to.

## One builder per repo by default

With scoped admission enabled, compatible scoped builds take no repo slot. `--parallel` cannot
bypass admission. A live claim can still block another build after handoff.

By default, and whenever an enabled project requires exclusive access, a regular build holds
its project's `repo:<project id>` lease from launch to handoff, taken in
the same transaction as its ticket and worktree leases. A second dispatch into that project is refused by
name (`repo:<project id> held by <holder> for <ref>; one builder per repo by default`) and nothing is queued, so two
builders do not race the same files. Without scoped admission, dispatch a second ticket known to touch other files with
`--parallel '<why>'`: it runs without the slot and the reason goes on the ticket's Decisions trail. Flake
and spike tickets, a model trial's second leg while its first leg builds and an item with no project take
no slot. The handoff, a
failed launch, a reclaim, `ob close` and `ob spinoff abandon` free it; a send-back, resume or reopen takes
it back when it is free and otherwise goes on without it, naming the builder that holds it.

## Home and team servers

`~/.config/ob/servers.jsonc` (`OB_SERVERS_FILE` moves it) can name two ob API servers: `home`, your own,
and `team`, a team's, each `{"url", "token_file", "access_file"?}`. `OMNISLASH_API` still wins: with it set,
or with no servers file, `ob` talks to one server as before. Each
command goes to the server that lists its project: a ref by its project key (with one lookup on the other
server when the first answers 404 for an alias), `--project` by the project map, and anything else to home.
`--server home|team` picks one for `list`, `search`, `agents`, `triage` and the rest, and is required, with both servers set, for a `worktree:` or `spinoff:` lease and for `spinoff claim`, `stamp` and `land`, which name no ticket. `spinoff queue <ref>` goes to its ticket's server.
`spinoff drain` and `reconcile` run on home, then on team, printing each pass under `[home]` or `[team]`
(`--json`: `{servers: [...]}`); a server that fails is named on stderr, the other's pass still runs and `ob`
exits 1, and `--server` runs one. A recovery line they print names `--server` too. Leases on `cpu:`,
`port:` and `flake:`, the night lock, secrets, creds and memory stay on home. `next`, `status` and
`inflight` read both servers at once and show them together, home's first: each row starts with `home` or
`team` (a `SERVER` column in `--table`, `[home]`/`[team]` headings in `status`), and `--json` adds a
`server` field to each entry. The night lock, the triage banner and the T3 threads come from home only. If
one server fails, its name goes to stderr, the other's rows still print and `ob` exits 1. Each server then
gets a 20s deadline and 5s of retry (`OB_API_TIMEOUT_MS` and `OB_API_RETRY_MS` still win).
`--server`, `--project` or `--repo` reads one server, unlabelled. See
[Running standalone](docs/guide.md#home-and-team-servers) for the file and the full routing table.

## Project secrets

A shared project keeps its secrets on the API server, under its own routes, apart from the owner's
personal `/secrets` store. A secret's name always goes in a POST body, never the URL; the project is the
only path parameter.

| Route | What it does |
|---|---|
| `GET /projects/:p/secrets` | the names, each one's current version, who wrote it and when; never a value |
| `POST /projects/:p/secrets/read {name, version?}` | the value of the current version, or of a version retired less than 24 hours ago |
| `POST /projects/:p/secrets/set {name, value}` | a new name as version 1; a name that exists is a 409 (rotate it) |
| `POST /projects/:p/secrets/rotate {name, value}` | the next version, retiring the current one; a missing name is a 404 |
| `POST /projects/:p/secrets/remove {name}` | deletes every version; a missing name is a 404 |

A scoped token reaches them with the `env` family (new tokens from `ob api-token add` carry it) and
the project in its grant. Any such token may read and write every secret of that project. Outside its
projects the answer is the unknown-project 404, and a token without `env` gets a 403. Every read, set,
rotate and remove writes an event (`project_secret.read` and so on) naming the project, the secret, the
version and the user, never the value. A rotate also deletes versions retired more than 24 hours ago. A
team server serves these routes while it refuses `/secrets`.

`ob env` is the command over these routes, `--project <p>` required on every subcommand:

| Command | What it does |
|---|---|
| `ob env list --project p` | one line per secret: `name`, `v<version>`, who wrote it, when; `--json` prints the response |
| `ob env get <name> --project p [--version n]` | the value alone on stdout |
| `ob env set <name> --project p` | a new secret, value read from stdin only |
| `ob env rotate <name> --project p` | the next version, value read from stdin only |
| `ob env rm <name> --project p` | every version of the secret |
| `ob env run --project p -- <cmd> [args...]` | runs `<cmd>` with every secret of the project added to its environment |

`ob env run` reads each secret once (each read is audited), writes no file, caches nothing and exits with
the command's exit code. A project outside the token's grant is the server's not-found, exit 1. With no API
configured, `ob env` runs the same handlers against the local store, audited as `admin`. A secret's name must be
an environment variable name (`^[A-Za-z_][A-Za-z0-9_]*$`), and `ob env run` refuses names that change what a
process runs or loads (`PATH`, `HOME`, `LD_*`, `DYLD_*`, `NODE_OPTIONS`, `BASH_ENV`, `BASH_FUNC_*`, `OB_*` and the like).

## Moving projects to another server

`ob project-move` moves whole projects from the database of the server it runs on to another server's, and
then takes them out of the first one. It runs on each server, never over the API:

1. `ob project edit <p> --status moving` on the source, for each project. The API then refuses every write to
   the project's rows, and every change to the project but its status (409 `project_moving`); reads still answer.
   That covers its items, build rows, agents, leases, team, links, today ranks, journal entries, docs, roadmap
   members, deploys, tournaments, overnight runs and decisions, the decision ending good night and the team's
   scheduled jobs, plus a GitHub sync, and `ob role tick` keeps those jobs due. Focus, the GitHub webhook, CI
   notify, review misses and `deploys run` stay open. Local `ob` commands on the server write the database
   directly and skip this check, so do not run them against a moving project.
2. `ob project-move export <p>... --out <dir>` on the source. It refuses, writing only its report, a project that is
   not moving, has a build row still running or holds a project secret.
3. Copy `<dir>` to the target, then `ob project-move import <dir>` and `ob project-move verify <dir>` there.
4. `ob project-move verify <dir>` and `ob project-move archive --manifest <dir>/manifest.json` on the source.

Archive moves the exported rows into the `archive_*` tables. A row written on the source after the export
stays live and is reported, and archive exits 1; so does every moved row it points at, such as an item a new
link reaches. Archive refuses, deleting nothing, when the export would now be refused, such as a team that gained
a project. Events with no item and the host and personal tables (config, secrets, people, email, calendar,
messages, standups, job runs) never move. Each step writes its report to `<dir>/report-<step>.txt`.
Project secrets do not move: set them on the target with `ob env set`, and remove them on the source with
`ob env rm` before setting the project `moving` (the API refuses that while it is moving).

## Scheduled jobs

`ob schedule add` stores a role-prompt or shell-command job; `ob role tick`, which the daemon runs every 15
minutes on each machine, runs it once it is due. A role job's prompt lands in its team role's inbox
(architect, sentinel or muse) and that same tick delivers it. A command job runs on the machine whose tick
claimed it (its `--host`, or any machine when none is named), `sh -c` in its `--cwd`, for at most 5
minutes, after that tick's deliveries; anything it leaves running in the background is stopped when it exits, and
the last 4000 characters of its output are kept on the run. A run with no outcome 30 minutes after it started is
marked failed. Cron times are UTC. The API server only claims due jobs;
it never runs a command. Under the good-night lock a job that respects it is skipped to its next time, or,
for a `--once` job, waits for the lock to end. A repeating role job added with `--while-building` is skipped
the same way while its team has no build launching, building or handed off; a build that waits on the owner (handed off in the owner's merge call, or building with a needs-human verdict) does not count. `ob schedule show <name>` lists its runs, `ob jobs` lists every
job's last status under the daemon jobs, and an enabled job that fails two runs in a row raises the
`schedule failing` alert (rule 13, which can reach the phone). The OB dashboard's `/schedules` page shows the
jobs and their runs, and pauses, resumes, runs now (it only makes the job due) and deletes them.

## Host job files

`ob jobs host fetch <id> [--out <dir>]` downloads the files a succeeded host job wrote on the API host again, as a
tar.gz from `GET /host-jobs/:id/files`, and unpacks it into `--out`, over what is there, or, without it, into `./<id>`, which is refused when it already
holds files. A job
that is still running (the route answers 409), failed, was lost or wrote no files (404) is refused by name and nothing
is downloaded. `ob jobs host <id>` prints `files: ob jobs host fetch <id>` when there is a tree to take.

## Quick start

```sh
bun install
bun apps/cli/src/index.ts --help
```

See [Install & develop](docs/guide.md#install--develop) for the full setup.
