import { intakeCommands, scopingCommands, processCommands } from "./request-ref.ts";

type HelpSection =
  | "Tasks"
  | "Queue & Focus"
  | "Projects & Docs"
  | "Spinoffs & Agents"
  | "T3 & Teams"
  | "Reviews & Models"
  | "Deploy & Ops"
  | "Integrations"
  | "System";

const HELP_SECTIONS: readonly HelpSection[] = [
  "Tasks",
  "Queue & Focus",
  "Projects & Docs",
  "Spinoffs & Agents",
  "T3 & Teams",
  "Reviews & Models",
  "Deploy & Ops",
  "Integrations",
  "System",
];

export interface FlagHelp {
  flag: string;
  description: string;
}

interface SubcommandHelp {
  summary: string;
  usage: readonly string[];
  flags?: readonly FlagHelp[];
  examples?: readonly string[];
  notes?: readonly string[];
}

export interface CommandHelp {
  section: HelpSection;
  summary: string;
  usage: readonly string[];
  acceptsPositional?: boolean;
  subcommands?: Readonly<Record<string, SubcommandHelp>>;
  subcommandAliases?: Readonly<Record<string, string>>;
  flags?: readonly FlagHelp[];
  examples?: readonly string[];
  notes?: readonly string[];
}

export interface EnvVarHelp {
  name: string;
  description: string;
}

export const GLOBAL_FLAGS: readonly FlagHelp[] = [
  { flag: "--json", description: "Emit parseable JSON on stdout (non-zero exit on error)" },
  { flag: "--table", description: "Render tabular output where supported" },
  { flag: "-q, --quiet", description: "Print minimal refs, ids, or values for scripting" },
  { flag: "--db <path>", description: "Use a specific local SQLite database file" },
  { flag: "--local", description: "Read from local replica without remote dispatch" },
  { flag: "-h, --help", description: "Show help for ob, a command, or a subcommand" },
];

export const ENV_VARS: readonly EnvVarHelp[] = [
  { name: "OB_DB_CLONE_FILE", description: "db clone profile (default ~/.config/ob/db-clone.json)" },
  { name: "OB_PLUGINS_FILE", description: "Command plugin list (default ~/.config/ob/plugins.json)" },
  { name: "OMNISLASH_PROJECTS_URL", description: "Projects dashboard origin for browser approval with ob signin" },
  { name: "OMNISLASH_API", description: "Base URL of the ob API server (enables HTTPS client mode)" },
  { name: "OMNISLASH_API_URL_FILE", description: "File holding API base URL (default ~/.omnislash_api_url)" },
  { name: "OMNISLASH_API_TOKEN", description: "API bearer token for one call (overrides token file)" },
  { name: "OMNISLASH_API_ACCESS_CLIENT_ID", description: "Cloudflare Access client id header for API requests" },
  { name: "OMNISLASH_API_ACCESS_CLIENT_SECRET", description: "Cloudflare Access client secret header for API requests" },
  { name: "OMNISLASH_API_ACCESS_FILE", description: "File holding Access client id/secret (~/.ob_access_service_token.json)" },
  { name: "OMNISLASH_API_DEPLOY_ENABLED", description: "Set to 1 on the API host to allow API-triggered deploys" },
  { name: "OMNISLASH_DEPLOY_REQUEST_FILE", description: "Trigger file path watched by the live deploy helper" },
  { name: "OMNISLASH_DEPLOY_TARGET", description: "Target deploy run records under (default omnislash)" },
  { name: "OMNISLASH_DEPLOY_SSH_HOST", description: "ssh destination for deploy run --ssh (user@host)" },
  { name: "OB_SERVERS_FILE", description: "Home and team servers file (default ~/.config/ob/servers.jsonc)" },
  { name: "OB_GATE_AFFECTED", description: "Run affected Moon tasks against MOON_BASE in this repo" },
  { name: "OB_SERVERS_CACHE_FILE", description: "Project to server map cache (default ~/.cache/ob/servers-projects.json)" },
  { name: "OB_API_TOKEN_FILE", description: "Bearer token file, mode 0600 (default ~/.ob_api_token)" },
  { name: "OB_API_TOKENS_FILE", description: "Scoped API tokens file, mode 0600 (default ~/.ob_api_tokens.json)" },
  { name: "OB_API_TIMEOUT_MS", description: "Client API call timeout in ms (default 150000)" },
  { name: "OB_API_REQUEST_TIMEOUT_MS", description: "Server per-request timeout in ms (default 120000)" },
  { name: "OB_API_RETRY_MS", description: "Client retry budget for refused connections (default 30000)" },
  { name: "OB_BIN", description: "The ob the land guard asks for the good-night lock (default: ob on PATH)" },
  { name: "OMNISLASH_STORE", description: "Authoritative DB engine: postgres (default) or sqlite" },
  { name: "OMNISLASH_STORE_TIMEOUT_MS", description: "Postgres transaction/NOTIFY timeout in ms (default 30000)" },
  { name: "OMNISLASH_PG_URL", description: "Postgres connection URL (overrides URL file)" },
  { name: "OMNISLASH_PG_URL_FILE", description: "File holding Postgres URL, mode 0600 (~/.omnislash_pg_url)" },
  { name: "OMNISLASH_DB", description: "Local SQLite database path (--db wins)" },
  { name: "OMNISLASH_DB_CREATE", description: "Set to 1 to allow creating a missing SQLite DB file" },
  { name: "OMNISLASH_SNAPSHOT_DIR", description: "Directory for db snapshot dumps (--dir wins)" },
  { name: "OMNISLASH_MEMORY_PATH", description: "Path to local MEMORY.md (~/.local/share/omnislash/MEMORY.md)" },
  { name: "OMNISLASH_WEB_BIND", description: "Bind address for web (--bind wins; default 127.0.0.1)" },
  { name: "OMNISLASH_WEB_TLS_CERT", description: "PEM certificate chain for web (--tls-cert wins)" },
  { name: "OMNISLASH_WEB_TLS_KEY", description: "PEM private key for web (--tls-key wins)" },
  { name: "OMNISLASH_MASTER_KEY_FILE", description: "Base64 32-byte secret-store master key file, mode 0600" },
  { name: "OMNISLASH_OB_BIN", description: "Path to ob binary invoked by API host background jobs" },
  { name: "OMNISLASH_HOST_JOB_OUT", description: "Where an API host job writes the files it returns" },
  { name: "OMNISLASH_CLAUDE_PROJECTS_DIR", description: "Override Claude transcripts dir for spinoff token backfill" },
  { name: "OMNISLASH_OPENCODE_DB_PATH", description: "Override OpenCode SQLite DB path for token backfill" },
  { name: "OMNISLASH_OPENCODE_API_SESSIONS", description: "Override OpenCode sessions JSON path for token backfill" },
  { name: "OMNISLASH_SENTRY_ENVIRONMENT", description: "Sentry environment tag for CLI error reporting" },
  { name: "OMNISLASH_DISABLE_FRONTIER", description: "Skip live GitHub issue lookups in wayfinder/next" },
  { name: "OB_T3_CREDENTIAL_FILE", description: "Override T3 Code credential file path" },
  { name: "OB_MODELS_FILE", description: "Path to models.jsonc (default ~/.config/ob/models.jsonc)" },
  { name: "OB_T3_SETTINGS", description: "settings.json models sync-favorites reads (~/.t3/userdata/settings.json)" },
  { name: "OB_REPOS_DIR", description: "Override private repo rules directory" },
  { name: "OMNISLASH_REPOS_DIR_FILE", description: "File holding the private repos dir (~/.omnislash_repos_dir)" },
  { name: "OMNISLASH_WIKI_DIR_FILE", description: "File holding the default wiki dir (~/.omnislash_wiki_dir)" },
  { name: "OB_GITHUB_OWNER", description: "Default GitHub owner for project remote inference" },
  { name: "OB_GITHUB_PR_READ", description: "Set to 'off' to skip live GitHub PR checks in spinoff" },
  { name: "OB_REVIEW_LEG_TIMEOUT_S", description: "Seconds per review attempt. Startup checks cap this at 30." },
  { name: "OB_REVIEW_DIFF_BASE", description: "Override diff base ref for review and telemetry (origin/main)" },
  { name: "OB_USAGE_TRANSCRIPTS", description: "Override Claude transcript directory for usage day" },
  { name: "OB_USAGE_T3_CACHE", description: "Override T3 usage cache JSON file for weekly pacing" },
  { name: "OB_TEAM_HOMES_DIR", description: "Override ~/dev, the parent of <team>/home, for team home repos" },
  { name: "OB_WIKI_DIR", description: "Override the wiki dir (wins over ~/.omnislash_wiki_dir)" },
  { name: "OB_LEASE_RUN_TASKSLASH", description: "Set to 0 to bypass TaskSlash in lease run" },
  { name: "OB_LEASE_RUN_ESCAPE", description: "Control systemd-run escape in lease run (0 off, 1 always)" },
  { name: "OB_LEASE_RUN_GRACE_MS", description: "Ms lease run waits after SIGTERM before SIGKILL (default 10000)" },
  { name: "OB_REMOTE", description: "Set to 0 to disable legacy remote_host SSH dispatch" },
  { name: "OB_REMOTE_HOP", description: "Loop guard set automatically on SSH hops (1)" },
];

export const COMMAND_HELP: Readonly<Record<string, CommandHelp>> = {
  // --- Tasks ---
  add: {
    section: "Tasks",
    summary: "Create a task, roadmap, decision, or learning item",
    usage: [
      "add <title> [--project <p>] [--priority <p>] [--body <text>|--body-file <file>]",
      "add --type roadmap|decision|learning <title> [type flags]",
    ],
    flags: [
      { flag: "--type <type>", description: "Item type: task (default), roadmap, decision, learning" },
      { flag: "--project <slug>", description: "Project slug or repo (inferred from git remote if omitted)" },
      { flag: "--repo <slug>", description: "Alias for --project" },
      { flag: "--kind <kind>", description: "Store-side project kind (local store only; refused over API)" },
      { flag: "--priority <p>", description: "critical, urgent, flake, high, medium, low, or none (0-6)" },
      { flag: "--body <text>", description: "Markdown item body" },
      { flag: "--body-file <file>", description: "Read body from a local file (mutually exclusive with --body)" },
      { flag: "--tag <tag>", description: "Attach a tag (repeatable)" },
      { flag: "--link <url>", description: "Link an external URL or GitHub issue" },
      { flag: "--issue", description: "Also create and link a GitHub issue on wayfinder_repo" },
      { flag: "--map <name>", description: "Add map:<name> label when creating a GitHub issue" },
      { flag: "--exec <mode>", description: "Add exec:<mode> label when creating a GitHub issue" },
      { flag: "--triage", description: "Flag item for the triage inbox" },
      { flag: "--from <repo>", description: "Origin repo for --triage (defaults to current repo)" },
      { flag: "--target-date <d>", description: "Roadmap target date (--type roadmap)" },
      { flag: "--source-ref <r>", description: "Roadmap source reference (--type roadmap)" },
      { flag: "--owner <who>", description: "Roadmap owner (--type roadmap)" },
      { flag: "--context <text>", description: "Decision context (--type decision)" },
      { flag: "--choice <text>", description: "Decision choice (--type decision)" },
      { flag: "--rationale <t>", description: "Decision rationale (--type decision)" },
      { flag: "--alternatives <t>", description: "Decision alternatives (--type decision)" },
      { flag: "--learn-kind <k>", description: "Learning kind (--type learning)" },
      { flag: "--progress <t>", description: "Learning progress (--type learning)" },
      { flag: "--source <src>", description: "Learning source (--type learning)" },
      { flag: "--why <text>", description: "Learning rationale (--type learning)" },
    ],
    examples: [
      'add "Fix login timeout" --project app --priority high --tag backend',
      'add "Cache invalidation spec" --project app --body-file spec.md',
      'add --type decision "Use Postgres" --choice postgres --rationale "Single store"',
    ],
    notes: [
      "Flags not accepted by the chosen --type are refused by name.",
      "Every item gets a per-project ref <KEY>-<seq> when its project has a key.",
    ],
  },

  edit: {
    section: "Tasks",
    summary: "Update an item's title, body, priority, or project",
    usage: [
      "edit <id> [--title <t>] [--body <text>|--body-file <file>] [--priority <p>] [--project <p>]",
      "edit <id> --priority <p> [--note <why>] [--holder <id>]",
    ],
    flags: [
      { flag: "--title <text>", description: "Replace the item title" },
      { flag: "--body <text>", description: "Replace the item body" },
      { flag: "--body-file <file>", description: "Replace body from a local file" },
      { flag: "--priority <p>", description: "Set priority (critical, urgent, flake, high, medium, low, none)" },
      { flag: "--project <slug>", description: "Move item to another project (issues a new ref, keeps old alias)" },
      { flag: "--repo <slug>", description: "Alias for --project" },
      { flag: "-m, --note <why>", description: "Why the priority changed, on the Decisions trail" },
      { flag: "--holder <id>", description: "Who changed it (default: human)" },
    ],
    examples: [
      "edit APP-12 --priority high",
      'edit APP-12 --title "Tighten session expiry" --body-file brief.md',
    ],
    notes: [
      "Setting --priority on a triaged item clears its triage flag.",
      "Unrecognized flags for edit are refused by name.",
    ],
  },

  triage: {
    section: "Tasks",
    summary: "List or resolve items in the triage inbox",
    usage: ["triage", "triage clear <id>", "triage reject <id>"],
    acceptsPositional: true,
    subcommands: {
      clear: {
        summary: "Clear the triage flag and keep the item open",
        usage: ["triage clear <id>"],
        examples: ["triage clear APP-12"],
      },
      reject: {
        summary: "Close a triaged item without working it",
        usage: ["triage reject <id> [--owner-yes] [--note <why>] [--no-github]"],
        flags: [
          { flag: "--owner-yes", description: "State that the owner asked to close this spike by name. This does not verify identity." },
          { flag: "-m, --note <why>", description: "Record why the item was rejected" },
          { flag: "--no-github", description: "Skip closing any linked GitHub issue" },
        ],
        examples: ['triage reject APP-12 --note "Duplicate of APP-9"'],
      },
    },
    examples: ["triage", "triage clear APP-12", "triage reject APP-14"],
    notes: ["Setting a priority via 'ob edit <id> --priority <p>' also clears the triage flag."],
  },

  note: {
    section: "Tasks",
    summary: "Append a timestamped note to an item",
    usage: ["note <id> <text>"],
    examples: ['note APP-12 "Confirmed root cause in auth middleware"'],
  },

  tag: {
    section: "Tasks",
    summary: "Add one or more tags to an item",
    usage: ["tag <id> <tag>... [--repo <slug>]"],
    flags: [{ flag: "--repo <slug>", description: "Also set the item's project/repo" }],
    examples: ["tag APP-12 backend bug-fix", "tag APP-12 frontend --repo web"],
    notes: ["See the tags already in use, most used first, with 'ob tags'."],
  },

  release: {
    section: "Tasks",
    summary: "List releases and inspect packages (admin only)",
    usage: ["release list [--stage <n>] [--status <state>] [--limit <n>] [--json]", "release snapshots <release-id> [--json]", "release snapshot <snapshot-id> [--json]", "release compare <snapshot-id> [<key>...] [--json]"],
    flags: [
      { flag: "--stage <n>", description: "Filter by stage 1 to 7" },
      { flag: "--status <state>", description: "Filter by active, paused or closed" },
      { flag: "--limit <n>", description: "Limit rows while keeping all matching counts" },
      { flag: "--json", description: "Print JSON" },
    ],
    notes: [
      "Freeze requires a PM session during Scoping and has no screen or command yet.",
    ],
    examples: ["release list --status active --limit 6"],
  },
  tags: {
    section: "Tasks",
    summary: "List every tag in use with how many items carry it, most used first",
    usage: ["tags [--project <slug>] [--json]"],
    flags: [
      { flag: "--project <slug>", description: "Count only this project's items" },
      { flag: "--repo <slug>", description: "Alias for --project" },
      { flag: "--json", description: "Print [{ tag, count }]" },
    ],
    examples: ["tags", "tags --project app --json"],
    notes: ["Read from the items themselves, open and closed, so a new tag shows as soon as an item carries it."],
  },

  untag: {
    section: "Tasks",
    summary: "Remove one or more tags from an item",
    usage: ["untag <id> <tag>..."],
    examples: ["untag APP-12 rework"],
  },

  link: {
    section: "Tasks",
    summary: "Create a typed relationship between two items",
    usage: ["link <id> <rel> <other>"],
    examples: [
      "link APP-15 blocks APP-12",
      "link APP-20 spun_off_from APP-12",
    ],
    notes: [
      "Relations: roadmap_member, spun_off_from, references, blocks, supersedes.",
      "'A blocks B': while B is open A ranks at B's priority, down a whole chain.",
      "A's stored priority is unchanged; 'ob show A' names what raised it.",
    ],
  },

  issue: {
    section: "Tasks",
    summary: "Manage links and sync checks with GitHub issues",
    usage: ["issue [list]", "issue <subcommand> [args]"],
    subcommands: {
      list: {
        summary: "List current ob item to GitHub issue pairs",
        usage: ["issue [list]"],
        examples: ["issue list"],
      },
      link: {
        summary: "Pair an existing ob item with an existing GitHub issue",
        usage: ["issue link <id> <#n|url>"],
        examples: ["issue link APP-12 #42"],
        notes: ["Refuses if the issue is linked elsewhere or the item already holds a Linear ref."],
      },
      unlink: {
        summary: "Clear an item's GitHub or Linear external reference",
        usage: ["issue unlink <id>"],
        examples: ["issue unlink APP-12"],
        notes: ["Preserves the item's notes, tags, links, history, and state."],
      },
      landed: {
        summary: "Check local git and spinoff records for whether work landed on main",
        usage: ["issue landed <id|#n> [--repo <path>]"],
        flags: [{ flag: "--repo <path>", description: "Git checkout path to inspect" }],
        examples: ["issue landed APP-12", "issue landed #42 -q"],
        notes: [
          "Runs git locally (never on the API host); -q prints landed, could-not-tell, or not-landed.",
          "Checks merge commits, leading commit scopes, merged branches, and spinoff rows.",
        ],
      },
      reconcile: {
        summary: "Suggest likely unlinked ob item and GitHub issue pairs",
        usage: ["issue reconcile [--limit <n>]"],
        flags: [{ flag: "--limit <n>", description: "Maximum candidate pairs to display" }],
        examples: ["issue reconcile --limit 20"],
        notes: ["Read-only; prints 'ob issue link' commands for human confirmation."],
      },
      drift: {
        summary: "Find drift between open/closed GitHub issues and ob item states",
        usage: ["issue drift [--repo <path>]"],
        flags: [{ flag: "--repo <path>", description: "Git checkout path to inspect" }],
        examples: ["issue drift"],
      },
    },
    examples: ["issue list", "issue link APP-12 #42", "issue landed APP-12"],
  },

  rm: {
    section: "Tasks",
    summary: "Delete an item from local tracking",
    usage: ["rm <id>"],
    examples: ["rm APP-12"],
    notes: ["Removes only ob tracking; linked GitHub issues are not modified."],
  },

  start: {
    section: "Tasks",
    summary: "Move an item to in-progress",
    usage: ["start <id> [--note <why>]"],
    flags: [{ flag: "-m, --note <why>", description: "Record a note on the Decisions trail" }],
    examples: ['start APP-12 --note "Picking up today"'],
  },

  ready: {
    section: "Tasks",
    summary: "Mark an item ready for review or pickup",
    usage: ["ready <id> [--note <why>]"],
    flags: [{ flag: "-m, --note <why>", description: "Record a note on the Decisions trail" }],
    examples: ["ready APP-12"],
  },

  block: {
    section: "Tasks",
    summary: "Mark an item blocked with a reason",
    usage: ["block <id> --reason <text> [--owner <who>] [--note <why>]"],
    flags: [
      { flag: "--reason <text>", description: "Why the item is blocked (or use --note)" },
      { flag: "--owner <who>", description: "Person or team unblocking it" },
      { flag: "-m, --note <why>", description: "Note recorded on the Decisions trail" },
    ],
    examples: ['block APP-12 --reason "Waiting on API token" --owner ops'],
    notes: ["Refuses done items, already-blocked items, and types without a blocked state."],
  },

  unblock: {
    section: "Tasks",
    summary: "Clear a block and restore the item's prior status",
    usage: ["unblock <id> [--note <why>]"],
    flags: [{ flag: "-m, --note <why>", description: "Record a note on the Decisions trail" }],
    examples: ['unblock APP-12 --note "Token rotated"'],
  },

  close: {
    section: "Tasks",
    summary: "Close an item, mirror linked GitHub issue, and land spinoffs",
    usage: ["close <id> [--owner-yes] [--note <why>] [--no-github] [--dry-run]"],
    flags: [
      { flag: "--owner-yes", description: "State that the owner asked to close this spike by name. This does not verify identity." },
      { flag: "-m, --note <why>", description: "Record closing summary on the Decisions trail" },
      { flag: "--no-github", description: "Skip closing the linked GitHub issue" },
      { flag: "--dry-run", description: "Validate and preview the close without writing" },
    ],
    examples: ['close APP-12 --note "Merged in PR #88"', "close APP-12 --dry-run"],
    notes: [
      "Marks active spinoff rows landed, settles builder T3 threads, and withdraws queued handoff notes.",
      "Accepting or dropping a spike answer clears review tags only. Closing requires --owner-yes.",
      "Closing a spike retires its spinoff row as failed without marking it landed.",
      "A ticket with a live demo row is not closed; end the demo with spinoff demo-done <ticket>.",
    ],
  },

  reopen: {
    section: "Tasks",
    summary: "Reopen a closed item and its linked GitHub issue",
    usage: ["reopen <id> [--note <why>] [--no-github] [--dry-run]"],
    flags: [
      { flag: "-m, --note <why>", description: "Record why the item was reopened" },
      { flag: "--no-github", description: "Skip reopening the linked GitHub issue" },
      { flag: "--dry-run", description: "Validate and preview the reopen without writing" },
    ],
    examples: ['reopen APP-12 --note "Regression seen in staging"'],
  },

  state: {
    section: "Tasks",
    summary: "Transition an item to an explicit validated state",
    usage: [
      "state <id> <state> [--owner-yes] [--note <why>] [--reason <r>] [--no-github] [--dry-run]",
      "state <id> <state> --repair <why>",
    ],
    flags: [
      { flag: "--owner-yes", description: "State that the owner asked to close this spike by name. This does not verify identity." },
      { flag: "-m, --note <why>", description: "Record a note on the Decisions trail" },
      { flag: "--reason <text>", description: "Reason when moving to blocked" },
      { flag: "--no-github", description: "Skip GitHub issue mirroring when closing or reopening" },
      { flag: "--dry-run", description: "Preview transition without writing" },
      { flag: "--repair <why>", description: "Skip the lifecycle's edge check (target must be in the vocab; not done or blocked); logged" },
    ],
    examples: ["state APP-12 done", 'state APP-12 open --note "Re-queued"', "state APP-12 open --repair 'legacy status qa'"],
    notes: [
      "Moving to done mirrors close; moving off blocked clears the block.",
      "A move the item's lifecycle does not allow is refused (exit 1); blocked needs --reason.",
      "--repair is local only (not over the API) and records 'repair: <why>' on the Decisions trail.",
    ],
  },

  // --- Queue & Focus ---
  next: {
    section: "Queue & Focus",
    summary: "Show prioritized next tasks to work on",
    usage: ["next [--project <slug|repo>]"],
    flags: [{ flag: "--project <slug>", description: "Show one project's dispatch queue" }],
    examples: ["next", "next --project app"],
    notes: [
      "Order: today_rank -> priority -> kind -> queue_rank -> updated.",
      "Priorities: critical, urgent, flake, high, medium, low, none.",
      "At >=98% weekly usage in the active models profile, lists critical items only.",
      "Over 10 points ahead of the weekday share of the week gone, lists critical, urgent, flake and high only.",
    ],
  },

  status: {
    section: "Queue & Focus",
    summary: "Show a live snapshot of agents, T3 threads, PRs, and focus",
    usage: ["status"],
    examples: ["status", "status --json"],
  },

  list: {
    section: "Queue & Focus",
    summary: "List items filtered by status, project, team, priority, or tag",
    usage: ["list [--open [--decisions]] [--status <s>] [--project <p>] [--team <t>] [--priority <p>] [--tag <t>]"],
    flags: [
      { flag: "--open", description: "Include only open items (not accepted or superseded decisions)" },
      { flag: "--decisions", description: "With --open, also show accepted and superseded decisions" },
      { flag: "--status <state>", description: "Filter by exact status" },
      { flag: "--kind <kind>", description: "Filter by project kind" },
      { flag: "--project <slug>", description: "Filter by project slug" },
      { flag: "--repo <slug>", description: "Alias for --project" },
      { flag: "--team <name>", description: "Filter to projects belonging to a team" },
      { flag: "--priority <p>", description: "Filter by priority level" },
      { flag: "--type <type>", description: "Filter by item type (task, roadmap, decision, learning, doc)" },
      { flag: "--tag <tag>", description: "Filter by tag (repeatable)" },
      { flag: "--since <when>", description: "Items created since date or duration" },
      { flag: "--updated-after <d>", description: "Items updated after timestamp or date" },
      { flag: "--by <field>", description: "Sort order: priority, updated, or created" },
      { flag: "--limit <n>", description: "Maximum number of items to return" },
    ],
    examples: ["list --open --project app", "list --open --decisions", "list --team core --priority high --limit 20"],
    notes: ["--decisions only widens --open: without --open every status is listed already, so it changes nothing."],
  },

  show: {
    section: "Queue & Focus",
    summary: "Display full detail and Decisions trail for an item",
    usage: ["show <id>"],
    examples: ["show APP-12", "show APP-12 --json"],
    notes: ["Accepts a per-project ref, a historical alias after a move, or a legacy numeric id."],
  },

  brief: {
    section: "Queue & Focus",
    summary: "Show compact status, links, and activity for an item or in-flight work",
    usage: ["brief <id>", "brief --in-flight"],
    flags: [{ flag: "--in-flight", description: "Summarize open PRs and open items across projects" }],
    examples: ["brief APP-12", "brief --in-flight --json"],
  },

  search: {
    section: "Queue & Focus",
    summary: "Full-text search across item titles and bodies",
    usage: ["search <query>"],
    examples: ['search "oauth callback"'],
  },

  today: {
    section: "Queue & Focus",
    summary: "Pin an item to today's focus list or clear pins",
    usage: ["today <id> [--rank <n>]", "today --clear"],
    flags: [
      { flag: "--rank <n>", description: "Explicit position in today's list" },
      { flag: "--clear", description: "Clear all today pins" },
    ],
    examples: ["today APP-12 --rank 1", "today --clear"],
  },

  order: {
    section: "Queue & Focus",
    summary: "Position an open item within its project's priority queue",
    usage: [
      "order <ref> --top [--priority <p>]",
      "order <ref> --before <other>",
      "order <ref> --after <other>",
    ],
    flags: [
      { flag: "--top", description: "Place item at the top of its priority band" },
      { flag: "--priority <p>", description: "Target priority band when using --top" },
      { flag: "--before <ref>", description: "Place immediately before another open item in the project" },
      { flag: "--after <ref>", description: "Place immediately after another open item in the project" },
      { flag: "-m, --note <why>", description: "Why, when the move changes the priority (Decisions trail)" },
      { flag: "--holder <id>", description: "Who moved it (default: human)" },
    ],
    examples: ["order APP-12 --top", "order APP-14 --before APP-12"],
    notes: [
      "Using --before/--after next to an item in another band moves it into that band.",
      "A move that changes the stored priority records it on the Decisions trail.",
    ],
  },

  focus: {
    section: "Queue & Focus",
    summary: "Set or clear the active focus project",
    usage: ["focus <project>", "focus --clear"],
    flags: [{ flag: "--clear", description: "Clear the active focus project" }],
    examples: ["focus app", "focus --clear"],
  },

  log: {
    section: "Queue & Focus",
    summary: "Record or list standup journal entries",
    usage: ['log <kudos|suggestion|comment> "<text>" [--about <handle>] [--item <id>]', "log list [--since <w>]"],
    acceptsPositional: true,
    subcommands: {
      list: {
        summary: "List recorded journal entries",
        usage: ["log list [--since <when>] [--type <kudos|suggestion|comment>]"],
        flags: [
          { flag: "--since <when>", description: "Only entries since date or duration" },
          { flag: "--type <kind>", description: "Filter by kudos, suggestion, or comment" },
        ],
        examples: ["log list --since 7d"],
      },
    },
    flags: [
      { flag: "--about <handle>", description: "Associate entry with a person handle" },
      { flag: "--item <id>", description: "Associate entry with an ob item" },
    ],
    examples: ['log kudos "Clean migration" --about alice', "log list --since 7d"],
  },

  standup: {
    section: "Queue & Focus",
    summary: "Save, view, and mark daily standup notes as posted",
    usage: ["standup [latest]", "standup save|set|posted"],
    subcommands: {
      latest: {
        summary: "Print the latest standup entry",
        usage: ["standup [latest]"],
        examples: ["standup latest", "standup --json"],
      },
      save: {
        summary: "Save a generated standup from stdin",
        usage: ["standup save"],
        examples: ["cat standup.md | ob standup save"],
      },
      set: {
        summary: "Replace the current standup text from stdin",
        usage: ["standup set"],
        examples: ["cat edited.md | ob standup set"],
      },
      posted: {
        summary: "Mark the current standup as posted",
        usage: ["standup posted"],
        examples: ["standup posted"],
      },
    },
    examples: ["standup latest", "standup posted"],
  },

  // --- Projects & Docs ---
  project: {
    section: "Projects & Docs",
    summary: "Register repos, request Projects projects and show release checks",
    usage: ["project [list]", "project <subcommand> [args]"],
    subcommands: {
      ...Object.fromEntries(Object.entries(intakeCommands).map(([verb, [args, summary]]) => [verb, {
        summary, usage: [`project ${verb} REF ${args ? args + " " : ""}[--json]`],
        notes: [
          "Run ob signin first. REF is PRJ-n or TEST-n with optional /Rm.",
          ...(verb === "measure" ? [
            "Define with register, countRule, sample, savingsFormula, exclusions[], qualityLimits[],",
            "and measures[{key, unit}]. Limits are an array of {key, day30, day90}.",
            "Each day has success and failure objects with op and value.",
          ] : []),
          ...(verb === "plan" ? [
            "Fallback fields are action, level, afterStepThree and owner (email).",
            "Incident fields are responsibleParty, io, deputyIo, operator, contain, preserveEvidence,",
            "routeToIo and noticeDecision.",
          ] : []),
          ...(verb === "product-privacy" ? [
            'Assigned PM only. Supply {"answer":"yes"}, {"answer":"no"} or {"answer":"unsure"}.',
          ] : []),
          ...(verb === "conditions" ? [
            "Provide rows with key, step, binding (if present), owner, evidence, passRule and validity.",
          ] : []),
          ...(Object.hasOwn(scopingCommands, verb) ? ["Read project scoping for the latest item version."] :
            !Object.hasOwn(processCommands, verb) ? ["Read intake and popia for Intake revisions."] : []),
          ...(Object.hasOwn(processCommands, verb) || verb === "advance"
            ? ["Read process for record.revision and the latest version."] : []),
        ],
      }])),
      solo: {
        summary: "Change solo mode as the signed-in CEO",
        usage: ["project solo PRJ-n on <email> <reason>", "project solo PRJ-n off <reason>"],
        notes: ["The named person must hold all five project roles. Any reassignment ends solo mode."],
      },
      create: {
        summary: "Request a Projects project for an active staff member (admin only)",
        usage: ["project create <file.json> --by <email> [--json]"],
        flags: [
          { flag: "--by <email>", description: "Use a unique active staff sign-in email" },
          { flag: "--json", description: "Print key, releaseId, workspace and path" },
        ],
        notes: [
          "Required strings: workspace, title, business, problem, whoToday, volume, success, safeExample.",
          "Optional string: timePerItem. Set workspace to test or live. Choosing live creates a real project.",
          `Example request.json\n{
  "workspace": "test",
  "title": "Stock review",
  "business": "Warehouse",
  "problem": "Slow counts",
  "whoToday": "Clerks",
  "volume": "Daily",
  "timePerItem": "One minute",
  "success": "Faster counts",
  "safeExample": "Pens"
}`,
        ],
        examples: ["project create request.json --by requester@example.test --json"],
      },
      show: {
        summary: "Show release checks, roles and next actions (admin only)",
        usage: ["project show <PRJ-n[/Rn]> [--json]"],
        notes: ["Use a Live or Test key. Omit /Rn only when one release is active or paused."],
        examples: ["project show PRJ-14", "project show TEST-1/R2 --json"],
      },
      list: {
        summary: "List projects with kind, remote, ref key, labels, stage, and status",
        usage: ["project [list] [--all] [--json]"],
        flags: [{ flag: "--all", description: "Include archived projects (hidden by default)" }],
        examples: ["project list", "project list --all --json"],
      },
      add: {
        summary: "Register a repo in a team (PRJ-n slugs are reserved)",
        usage: ["project add <name> --kind <k> --team <t> [--remote <url>] [--key <KEY>] [--icon <e>] [--display-name <t>]"],
        flags: [
          { flag: "--kind <kind>", description: "Project kind (required)" },
          { flag: "--team <team>", description: "Team the project belongs to (required; it must exist, see `t3 team list`)" },
          { flag: "--remote <url>", description: "Git remote URL" },
          { flag: "--key <KEY>", description: "Unique 2-4 uppercase letter ref key" },
          { flag: "--icon <emoji>", description: "Short icon label for dashboards and threads" },
          { flag: "--display-name <t>", description: "Human display name (up to 40 chars)" },
        ],
        examples: ["project add web --kind product --team core --key WEB --remote https://github.com/org/web"],
        notes: [
          "A project always belongs to one team; to change it, use `t3 team move`",
        ],
      },
      edit: {
        summary: "Edit your active Intake request or update a repo project",
        notes: ["After ob signin, supply only changed fields for PRJ-n or TEST-n (default /R1).", "Empty timePerItem clears it. Only a real change reopens review. --json includes stored fields."],
        usage: ["project edit PRJ-n[/Rm] <file.json> [--json]", "project edit <name> [--remote <url>] [--kind <k>] [--key <KEY>] [--stage <s>] [--status <s>]"],
        flags: [
          { flag: "--remote <url>", description: "Update git remote URL" },
          { flag: "--kind <kind>", description: "Update project kind" },
          { flag: "--key <KEY>", description: "Set or change ref key (renumbers items, keeps aliases)" },
          { flag: "--icon <emoji>", description: "Set or clear ('') icon label" },
          { flag: "--display-name <t>", description: "Set or clear ('') display name" },
          { flag: "--stage <stage>", description: "alpha, beta, rc, stable, legacy, or none" },
          { flag: "--status <status>", description: "active, paused, archived or moving (held projects get no dispatch)" },
        ],
        examples: ["project edit web --stage beta --icon 🌐", "project edit web --status paused"],
      },
      pause: {
        summary: "Pause a project: no dispatch, left out of next and team loops",
        usage: ["project pause <name>"],
        examples: ["project pause web"],
      },
      resume: {
        summary: "Set a paused or archived project back to active",
        usage: ["project resume <name>"],
        examples: ["project resume web"],
      },
      archive: {
        summary: "Archive a project: paused, and hidden from project list without --all",
        usage: ["project archive <name>"],
        examples: ["project archive web"],
      },
      rename: {
        summary: "Rename a project slug in place while preserving item refs",
        usage: ["project rename <old> <new>"],
        examples: ["project rename old-web web"],
      },
      rm: {
        summary: "Remove a project (refuses with open items unless --force)",
        usage: ["project rm <name> [--force]"],
        flags: [{ flag: "--force", description: "Remove even when open items reference the project" }],
        examples: ["project rm legacy-app --force"],
      },
      rules: {
        summary: "Print a project's release stage and private agent rules",
        usage: ["project rules <project>"],
        examples: ["project rules web", "project rules web --json"],
      },
      wire: {
        summary: "Build a checkout's .opencode/ wiring (plugins, launcher, agent) and git-exclude it",
        usage: ["project wire <project> [--dir <path>]"],
        flags: [{ flag: "--dir <path>", description: "Target checkout directory (defaults to cwd)" }],
        examples: ["project wire web --dir ~/dev/web"],
      },
    },
    examples: ["project list", "project edit web --stage alpha", "project pause web", "project rules web"],
  },

  wiki: {
    section: "Projects & Docs",
    summary: "Read, refresh, and audit project wiki pages and incident logs",
    usage: ["wiki [list]", "wiki <name>", "wiki <subcommand> [args]"],
    acceptsPositional: true,
    subcommands: {
      list: {
        summary: "List project and topic pages in wiki/",
        usage: ["wiki [list]"],
        examples: ["wiki list"],
      },
      refresh: {
        summary: "Refresh generated facts blocks on project wiki pages",
        usage: ["wiki refresh [<project>]"],
        examples: ["wiki refresh", "wiki refresh web"],
      },
      check: {
        summary: "Audit wiki pages and incident logs for staleness or bad entries",
        usage: ["wiki check"],
        examples: ["wiki check"],
      },
      incidents: {
        summary: "List incident areas or print an area's incident log",
        usage: ["wiki incidents [<area>]"],
        examples: ["wiki incidents", "wiki incidents deploy"],
      },
      log: {
        summary: "Append a new entry to an area's incident log",
        usage: ['wiki log <area> "<title>" --what <t> [--cause <t>] [--fix <t>] [--ticket <r>] [--date <d>]'],
        flags: [
          { flag: "--what <text>", description: "What happened (required)" },
          { flag: "--cause <text>", description: "Root cause (defaults to unknown)" },
          { flag: "--fix <text>", description: "Fix applied (defaults to open)" },
          { flag: "--ticket <ref>", description: "Related ticket ref(s), comma-separated" },
          { flag: "--date <date>", description: "Incident date YYYY-MM-DD (defaults to today)" },
          { flag: "--new-area", description: "Allow creating a new incident area outside defaults" },
        ],
        examples: ['wiki log deploy "Build failed" --what "Missing asset" --fix "Rebuilt dist"'],
      },
    },
    examples: ["wiki list", "wiki web", "wiki incidents deploy"],
  },

  plan: {
    section: "Projects & Docs",
    summary: "Track planning items outside the work queue",
    notes: ["Saves record the caller and refuse or hold sensitive input.", "Actions can close without --resolution. Questions and risks require it."],
    usage: [
      "plan add <kind> <title> --initiative <ref> --release <Rn> [--project <p>] [--key <key>]",
      "plan list --initiative <ref> [--release <Rn>] [--kind <kind>] [--open]",
      "plan show <id|initiative:key>",
      "plan set <id> --expect <n> [--title <title>] [--release <Rn>] [--clear owner|due|scope|step|test]...",
      "plan resolve <id> --expect <n> [--resolution <text>]",
      "plan reopen <id> --expect <n>",
    ],
    flags: [
      { flag: "--expect <revision>", description: "From ob plan show. No generic edits or notes." },
      { flag: "--blocking / --no-blocking", description: "Questions and risks block by default" },
      { flag: "--owner <name> --due YYYY-MM-DD", description: "Assign responsibility and due date" },
      { flag: "--test <key>", description: "Link a question to a criterion" },
      { flag: "--in / --out", description: "Set membership. Scope edits void PM review." },
      { flag: "--priority must|should|could [--scope <key>] [--step <n>]", description: "Classify a requirement" },
      { flag: "--covers <key>", description: "Name the requirement tested by a criterion" },
    ],
  },
  staff: {
    section: "Projects & Docs",
    summary: "Manage staff roles and grants and check decision authority",
    usage: [
      "staff list [--json]",
      "staff resolve <email> [--release <id>] [--decision <d>] [--made-by <email>] [--json]",
      "staff bootstrap-ceo <email>",
      "staff role set <role> <email> --by <email>",
      "staff role end <role> <email> --by <email>",
      "staff assign <initiative> <role> <email> --by <email>",
      "staff unassign <initiative> <role> --by <email>",
      "staff grant KIND EMAIL --by X [--release R] [--role ROLE] [--decision D]... [--until ISO] [--reason X]",
      "staff revoke <grant-id> --reason <text> --by <email>",
    ],
    acceptsPositional: true,
    notes: ["Admin only. Set jasper_signin_domain before bootstrap. --by names the person acting.",
      "The CEO or the initiative's sponsor can assign, replace or remove its PM.",
      "Without a sponsor, the assigned PM can approve the discovery budget and start discovery in Intake.",
      "The assignee must be an active employee with the company PM role.",
      "Grant kinds are deputy, deputy_io, tester, pilot_user and fallback_owner. All commands accept --json."],
  },
  capability: {
    section: "Projects & Docs",
    summary: "Track shared capabilities, Scoping confirmations and provider proposals",
    usage: [
      "capability list [--json]", "capability show <key> [--json]",
      "capability add <key> <name> [--provider-kind K --provider P] [--state S] --by X [--on D]",
      "capability set <key> [--name N] [--provider-kind K --provider P] [--state S] --by X [--on D]",
      "capability need <key> --initiative I --release R --by X [--on D]",
      "capability confirm <key> --initiative I --release R --stage scoping --by X [--on D]",
      "capability propose <key> --initiative I --by X [--on D]",
    ],
    acceptsPositional: true,
    notes: ["Saves refuse or hold sensitive input and record the caller separately from --by.", "Kinds are none, release, provider_project and vendor.", "States are proposed, planned and live. Days use YYYY-MM-DD."],
  },

  doc: {
    section: "Projects & Docs",
    summary: "Manage versioned reference documents under a project",
    usage: ["doc [list]", "doc <subcommand> [args]"],
    subcommands: {
      list: {
        summary: "List reference documents",
        usage: ["doc [list] [--project <p>]"],
        flags: [{ flag: "--project <slug>", description: "Filter documents by project" }],
        examples: ["doc list --project personal"],
      },
      add: {
        summary: "Create a reference document under a project",
        usage: ["doc add <title> --project <p> (--body <text> | --body-file <file>)"],
        flags: [
          { flag: "--project <slug>", description: "Project to file the document under (required)" },
          { flag: "--body <text>", description: "Document body text" },
          { flag: "--body-file <file>", description: "Read body text from a local file" },
        ],
        examples: ['doc add "Runbook" --project ops --body-file runbook.md'],
      },
      show: {
        summary: "Print a document with its current version number or show an earlier version",
        usage: ["doc show <id|ref> [--version <n>]"],
        flags: [{ flag: "--version <n>", description: "Print version n (1 is oldest)" }],
        examples: ["doc show OPS-4", "doc show OPS-4 --version 1"],
      },
      history: {
        summary: "List saved versions of a document, newest first",
        usage: ["doc history <id|ref>"],
        examples: ["doc history OPS-4"],
      },
      set: {
        summary: "Update a document's body and/or title, preserving prior version",
        usage: ["doc set <id|ref> [--body <text> | --body-file <file>] [--title <t>] [--expect-version <n>]"],
        flags: [
          { flag: "--body <text>", description: "Replacement body text" },
          { flag: "--body-file <file>", description: "Read replacement body from a local file" },
          { flag: "--title <text>", description: "Optional new document title" },
          { flag: "--expect-version <n>", description: "Save only if the current version is n. Required for documents in any package snapshot." },
        ],
        examples: ["doc set OPS-4 --body-file runbook.md --expect-version 3"],
      },
    },
    examples: ["doc list", "doc show OPS-4 --version 1"],
  },

  roadmap: {
    section: "Projects & Docs",
    summary: "View roadmap items and their progress",
    usage: ["roadmap [list | <id>]"],
    acceptsPositional: true,
    subcommands: {
      list: {
        summary: "List roadmap items",
        usage: ["roadmap [list]"],
        examples: ["roadmap list"],
      },
    },
    examples: ["roadmap", "roadmap APP-3"],
  },

  decision: {
    section: "Projects & Docs",
    summary: "View recorded decisions or supersede an older one",
    usage: ["decision [list | <id>]", "decision supersede <new> <old>"],
    acceptsPositional: true,
    subcommands: {
      list: {
        summary: "List decision items",
        usage: ["decision [list]"],
        examples: ["decision list"],
      },
      supersede: {
        summary: "Mark an older decision as superseded by a newer one",
        usage: ["decision supersede <new> <old>"],
        examples: ["decision supersede APP-20 APP-5"],
      },
    },
    examples: ["decision list", "decision APP-20", "decision supersede APP-20 APP-5"],
  },

  learning: {
    section: "Projects & Docs",
    summary: "View recorded learnings",
    usage: ["learning [list | <id>]"],
    acceptsPositional: true,
    subcommands: {
      list: {
        summary: "List learning items",
        usage: ["learning [list]"],
        examples: ["learning list"],
      },
    },
    examples: ["learning list", "learning APP-9"],
  },

  memory: {
    section: "Projects & Docs",
    summary: "Append to or display this machine's capped MEMORY.md",
    usage: ['memory add "<fact>"', "memory show"],
    subcommands: {
      add: {
        summary: "Append a bullet to local MEMORY.md and record a learning item",
        usage: ['memory add "<fact>"'],
        examples: ['memory add "Always run moon lint before pushing"'],
        notes: ["Keeps local MEMORY.md under 4k chars by dropping oldest bullets."],
      },
      show: {
        summary: "Print this machine's MEMORY.md",
        usage: ["memory show"],
        examples: ["memory show"],
      },
    },
    examples: ['memory add "Prefer bun test for unit runs"', "memory show"],
    notes: [
      "Override file location with OMNISLASH_MEMORY_PATH (see 'ob help environment').",
      "OpenCode prepends MEMORY.md to every request in a checkout wired by 'ob project wire'.",
    ],
  },

  overnight: {
    section: "Projects & Docs",
    summary: "Track overnight autonomous runs, decisions, and summaries",
    usage: ["overnight <subcommand> [args]"],
    subcommands: {
      start: {
        summary: "Create or show the night's overnight summary doc",
        usage: ["overnight start [--project <p>] [--date <YYYY-MM-DD>]"],
        flags: [
          { flag: "--project <slug>", description: "Project slug (inferred from cwd if omitted)" },
          { flag: "--date <date>", description: "Run date YYYY-MM-DD (defaults to local today)" },
        ],
        examples: ["overnight start --project app"],
      },
      decide: {
        summary: "Record an accepted overnight or daytime architect decision",
        usage: ['overnight decide "<title>" --what <t> --why <t> [--doubt <t>] [--undo <t>] [--night <d>] [--at <when>]'],
        flags: [
          { flag: "--what <text>", description: "Decision made (required)" },
          { flag: "--why <text>", description: "Rationale (required)" },
          { flag: "--doubt <text>", description: "Open doubt or risk" },
          { flag: "--undo <text>", description: "How to revert if needed" },
          { flag: "--context <text>", description: "Additional context" },
          { flag: "--project <slug>", description: "Project slug" },
          { flag: "--night <date>", description: "Attach decision to a specific overnight run YYYY-MM-DD" },
          { flag: "--at <when>", description: "When decided: YYYY-MM-DD (00:00 UTC) or an ISO date-time with a zone; default now" },
        ],
        examples: ['overnight decide "Skip cache" --what "Bypass Redis" --why "Stale reads" --night 2026-11-21'],
      },
      summary: {
        summary: "Append a bullet to a section of the night's summary",
        usage: ["overnight summary <shipped|review|skipped|next> --add <line> [--project <p>] [--date <d>]"],
        flags: [
          { flag: "--add <line>", description: "Bullet text to append (required)" },
          { flag: "--project <slug>", description: "Project slug" },
          { flag: "--date <date>", description: "Run date (defaults to latest run)" },
        ],
        examples: ['overnight summary shipped --add "Merged PR #42"'],
      },
      show: {
        summary: "Display an overnight summary and its decisions",
        usage: ["overnight show [--project <p>] [--date <YYYY-MM-DD>]"],
        flags: [
          { flag: "--project <slug>", description: "Project slug" },
          { flag: "--date <date>", description: "Run date (defaults to latest run)" },
        ],
        examples: ["overnight show --project app"],
      },
      list: {
        summary: "List overnight runs and optionally validate summary headings",
        usage: ["overnight list [--project <p>] [--since <YYYY-MM-DD>] [--check]"],
        flags: [
          { flag: "--project <slug>", description: "Project slug" },
          { flag: "--since <date>", description: "Include runs on/after YYYY-MM-DD" },
          { flag: "--check", description: "Exit 1 if any run summary has malformed headings" },
        ],
        examples: ["overnight list --check"],
      },
      backfill: {
        summary: "Date each decision imported from the wayfinder reviews to its night",
        usage: ["overnight backfill [--project <p>] [--dry-run]"],
        flags: [
          { flag: "--project <slug>", description: "Only this project's decisions" },
          { flag: "--dry-run", description: "Print what would change and write nothing" },
        ],
        examples: ["overnight backfill --dry-run", "overnight backfill"],
        notes: ["Sets decided_at to <night>T00:00:00Z from the overnight:<night> tag. Running it again changes nothing."],
      },
    },
    examples: ["overnight start", "overnight show", "overnight list --check"],
  },

  flake: {
    section: "Queue & Focus",
    summary: "Hold a machine for flake work, so flake builds refuse to run there",
    usage: ["flake <subcommand> [args]"],
    subcommands: {
      hold: {
        summary: "Hold a machine for flake work, on the owner's word only",
        usage: ["flake hold <machine> --reason '<rule>' [--alias <name-or-address>]..."],
        flags: [
          { flag: "--reason <rule>", description: "The owner's rule, named in every refusal and launch prompt (required)" },
          { flag: "--alias <name-or-address>", description: "Another name or address of the machine; repeat for more" },
        ],
        examples: ["flake hold build-box --reason 'No flake work on the build box this week' --alias build-box.lan"],
        notes: [
          "A host matches a hold by its machine name or any alias, as team --machines matches.",
          "On a held machine, flake dispatches, claims and flake:slot takes refuse, --no-flake-slot too.",
          "Every flake launch prompt names each live hold.",
        ],
      },
      lift: {
        summary: "Lift the flake hold on a machine",
        usage: ["flake lift <machine>"],
        examples: ["flake lift build-box"],
      },
      holds: {
        summary: "List the machines held for flake work",
        usage: ["flake holds"],
        examples: ["flake holds", "flake holds --json"],
      },
    },
    examples: ["flake holds", "flake lift build-box"],
  },

  night: {
    section: "Queue & Focus",
    summary: "Lock starting and landing work until morning, on every machine",
    usage: ["night <subcommand> [args]"],
    subcommands: {
      start: {
        summary: "Lock work until the next 07:00 (or --until), and list the scheduled T3 tasks due before then",
        usage: ["night start [--until <HH:MM>]"],
        flags: [{ flag: "--until <HH:MM>", description: "End at the next local HH:MM, 24 hour (default 07:00)" }],
        examples: ["night start", "night start --until 08:30"],
      },
      status: {
        summary: "Print whether the lock is on and until when",
        usage: ["night status"],
        examples: ["night status", "night status --json"],
        notes: ["Exit 0 locked, 1 off (an answer, not a failure), 2 usage, 3 the lock could not be read."],
      },
      end: {
        summary: "End the lock early; the reason goes on the project's Decisions trail",
        usage: ['night end --urgent "<why>" [--project <slug>]'],
        flags: [
          { flag: "--urgent <why>", description: "Why it cannot wait for morning (required while the lock is on)" },
          { flag: "--project <slug>", description: "Project whose Decisions trail records it (inferred from cwd if omitted)" },
        ],
        examples: ['night end --urgent "prod is down" --project app'],
      },
    },
    examples: ["night start", "night status", 'night end --urgent "prod is down"'],
    notes: [
      "While it is on, close, deploy run, spinoff drain and spinoff [queue] <ref> are refused (exit 1).",
      "Reads, add, night and the spinoff handoff steps still run.",
      "A lock that cannot be read warns and lets the command run.",
      "status and next open with the lock's line; role tick keeps inbox rows and starts and sends nothing.",
    ],
  },

  // --- Spinoffs & Agents ---
  spinoff: {
    section: "Spinoffs & Agents",
    summary: "Dispatch, inspect, hand off, and clean up builder worktrees",
    usage: [
      "spinoff <ticket|#issue> [--repo <slug|path>] [--complexity <1-10>] [--model <m>] [--effort <e>] [flags]",
      "spinoff <subcommand> [args]",
    ],
    acceptsPositional: true,
    subcommandAliases: { ready: "handoff" },
    subcommands: {
      queue: {
        summary: "Enqueue a spinoff row without launching it immediately",
        usage: ["spinoff queue <ticket|#issue> [--repo <slug|path>] [--complexity <1-10>] [--model <m>] [--effort <e>]"],
        flags: [
          { flag: "--repo <p>", description: "Target repo path or org/name slug" },
          { flag: "--branch <name>", description: "Explicit git branch name" },
          { flag: "--worktree <dir>", description: "Explicit existing worktree path" },
          { flag: "--launcher <l>", description: "Launcher (t3)" },
          { flag: "--complexity <n>", description: "Score 1-10 that picks the builder model (default 5)" },
          { flag: "--tier <tier>", description: "Old alias: simple=2, medium=5, complex=8" },
          { flag: "--model <m>", description: "[provider:]model for this row only; checked at launch (queue checks Opus-high only)" },
          { flag: "--effort <lvl>", description: "low, medium, high, xhigh, or max" },
          { flag: "--opus-high <q>", description: "Owner ask quote required for Opus high+ effort" },
          { flag: "--brief <path>", description: "Brief file or '-' for stdin" },
          { flag: "-m, --note <why>", description: "Complexity rationale recorded on the Decisions trail" },
          { flag: "--holder <id>", description: "Dispatch under an existing ticket/worktree lease" },
          { flag: "--no-check <why>", description: "Override the drilled-ticket dispatch gate" },
          { flag: "--no-flake-slot <w>", description: "Bypass the machine-wide flake:slot lease" },
          { flag: "--parallel <why>", description: "Skip repo slot by default. Reason goes on the trail. Scoped admission still applies" },
          { flag: "--over-usage <why>", description: "Override the >=98% weekly usage gate" },
          { flag: "--no-pace <why>", description: "Dispatch below high while usage runs ahead of the week" },
          { flag: "--allow-paused <w>", description: "Queue a paused or archived project's ticket" },
          { flag: "--no-trial", description: "Launch a single build during an active model trial" },
        ],
        examples: ["spinoff queue APP-12 --complexity 5"],
      },
      drain: {
        summary: "Reclaim lapsed claims, reconcile landed work, and launch queued rows",
        usage: ["spinoff drain [--repo <slug|path> | --all] [--holder <id>] [--note <why>]"],
        flags: [
          { flag: "--repo <p>", description: "Drain queued rows for a specific repo" },
          { flag: "--all", description: "Drain queued rows across all repos" },
          { flag: "--holder <id>", description: "Drain under an existing lease holder" },
          { flag: "-m, --note <why>", description: "Note recorded on transitions" },
        ],
        examples: ["spinoff drain", "spinoff drain --all"],
      },
      reconcile: {
        summary: "Mark merged/closed spinoffs landed and mirror T3 run state",
        usage: ["spinoff reconcile [--holder <id>] [--note <why>]"],
        flags: [
          { flag: "--holder <id>", description: "Treat this holder's lease as the reviewer's own" },
          { flag: "-m, --note <why>", description: "Note recorded on landed rows" },
        ],
        examples: ["spinoff reconcile"],
        notes: [
          "Matches landing commits on origin/main past base_sha (never chart/docs notes).",
          "Mirrors live T3 run states onto existing agent rows without overwriting workflow status.",
        ],
      },
      watch: {
        summary: "Block watching local SQLite DB dir for newly landed/handed-off rows",
        usage: ["spinoff watch [--once]"],
        flags: [{ flag: "--once", description: "Exit 0 after reporting the first new completion" }],
        examples: ["spinoff watch --once"],
        notes: ["SQLite-only; under Postgres use 'ob spinoff list --status landed'."],
      },
      handoff: {
        summary: "Hand a build to the Sentinel or a reviewed spike answer to the Architect",
        usage: ["spinoff handoff [<ticket|id>] [--note <summary>] [--report <file>] [--tier-fit <r>]"],
        flags: [
          { flag: "-m, --note <text>", description: "One-line summary recorded on the Decisions trail" },
          { flag: "--report <file>", description: "Attach Done check and review report to the trail" },
          { flag: "--tier-fit <r>", description: "Builder tier rating: lower, right, or higher" },
          { flag: "--tier-fit-why <t>", description: "One-line reason for the tier-fit rating" },
          { flag: "--no-note", description: "Stamp handed-off without queueing a team notification" },
          { flag: "--ci-unchecked <w>", description: "Override unreadable CI with a recorded reason" },
          { flag: "--branch <b>", description: "Gate this branch: a later PR of the same ticket" },
          { flag: "--owner-yes", description: "The lead approved this needs-human build" },
        ],
        examples: [
          'spinoff handoff APP-12 --note "Added unit tests" --tier-fit right --tier-fit-why "Fit well"',
          "spinoff handoff APP-12 --branch app-12-part-2 --note 'Second PR'",
        ],
        notes: [
          "Alias: 'spinoff ready'. Releases builder ticket/worktree leases.",
          "A needs-human build is refused without --owner-yes; a builder never passes it on its own.",
          "Refuses dirty worktrees, missing checkouts, already-landed rows, or failing/pending PR CI.",
          "Repeat handoff on an already handed-off row with a removed checkout still releases builder leases.",
          "A worktree on another branch than the row's hands that branch off; a handed-off row is gated again.",
          "A row a scoped token user dispatched is told in that user's dispatching thread, never the sentinel.",
        ],
      },
      state: {
        summary: "Record a spinoff's verdict on its row (every repo but personal)",
        usage: ["spinoff state <ticket|id> <landable|needs-human|blocked|partial> [--reason <r>] [--gate <g>]"],
        flags: [
          { flag: "--reason <line>", description: "Short reason for needs-human, blocked, or partial" },
          { flag: "--gate <line>", description: "Gate summary and skeptical-review tally" },
        ],
        examples: ['spinoff state APP-12 landable --gate "moon gate green; skeptical-review: 0 open"'],
      },
      phase: {
        summary: "Set a spinoff row's role phase inside its status",
        usage: ["spinoff phase <ticket|id> <reviewing|pr_ci|updating_pr|gating|owner_merge_call>"],
        notes: [
          "building holds reviewing, pr_ci and updating_pr; handed-off holds gating and owner_merge_call.",
          "Any other status holds no phase.",
          "A phase the status does not hold is refused (exit 1, 409) and logged for 'ob machine audit'.",
          "sendback sets updating_pr; every other move clears it.",
          "A handed-off row waits for the sentinel with no phase.",
          "The sentinel sets gating when it starts the gate: spinoff phase <ticket> gating.",
          "A needs-human verdict recorded after the handoff sets owner_merge_call.",
        ],
        examples: ["spinoff phase APP-12 reviewing", "spinoff phase APP-12 pr_ci --json"],
      },
      mix: {
        summary: "Report the dispatch mix by complexity band (1-3, 4-6, 7-10) against the 50/30/20 target",
        usage: ["spinoff mix [--since <date>]"],
        flags: [{ flag: "--since <date>", description: "Include rows requested on/after YYYY-MM-DD" }],
        examples: ["spinoff mix --since 2026-11-01"],
      },
      "style-report": {
        summary: "Compare historical token usage and verdicts for caveman-ultra and normal builds",
        usage: ["spinoff style-report [--since <date>] [--json]"],
        flags: [{ flag: "--since <date>", description: "Include landed rows launched on/after YYYY-MM-DD" }],
        examples: ["spinoff style-report --since 2026-12-16", "spinoff style-report --json"],
      },
      abandon: {
        summary: "Retire a launched-but-unbuilt spinoff without marking it landed",
        usage: ["spinoff abandon <row-id|ticket> [--owner-yes] [--note <why>] [--force]"],
        flags: [
          { flag: "--owner-yes", description: "State that the owner asked to close this spike by name. This does not verify identity." },
          { flag: "-m, --note <why>", description: "Reason stored on the abandoned row" },
          { flag: "--force", description: "Abandon even if commits exist past base_sha or thread will not settle" },
        ],
        examples: ['spinoff abandon APP-12 --note "Wrong repo"'],
        notes: ["Interrupts the T3 thread, releases builder leases, and refuses rows with commits past base_sha."],
      },
      "demo-done": {
        summary: "End a demo: stop its processes, remove its worktree and branch, close the ticket",
        usage: ["spinoff demo-done <ticket> [--note <why>]"],
        flags: [{ flag: "--note <why>", description: "Stored on the row as demo: <why> (default done)" }],
        examples: ['spinoff demo-done APP-12 --note "shown to the owner"'],
        notes: [
          "Runs on the machine that holds the demo's worktree; elsewhere it exits 1 and names the path.",
          "Each process whose cwd or binary is inside the worktree gets SIGTERM, then SIGKILL after 10 s.",
          "Every step can run again: a second run reports what is already done.",
        ],
      },
      sendback: {
        summary: "Return a handed-off spinoff to its builder with feedback",
        usage: ['spinoff sendback <ticket|id> --note "<what to fix>" [--over-usage <why>]'],
        flags: [
          { flag: "-m, --note <text>", description: "Feedback queued to the builder thread (required)" },
          { flag: "--over-usage <why>", description: "Override the >=98% weekly usage gate" },
        ],
        examples: ['spinoff sendback APP-12 --note "Fix failing lint check"'],
      },
      resume: {
        summary: "Move a handed-off spinoff back to building; the work continues on the same row",
        usage: ['spinoff resume <row|ticket> --note "<the work that continues>"'],
        flags: [{ flag: "-m, --note <text>", description: "The work that continues, recorded on the ticket trail (required)" }],
        examples: ['spinoff resume APP-12 --note "design doc merged; building the rest"'],
        notes: ["Not a send-back: clears the phase and sends no note to the builder.", "The row leaves the sentinel inbox."],
      },
      reopen: {
        summary: "Move an erroneously landed spinoff row back to building",
        usage: ['spinoff reopen <row|ticket> --note "<why>"'],
        flags: [{ flag: "-m, --note <why>", description: "Reason recorded on the ticket trail (required)" }],
        examples: ['spinoff reopen APP-12 --note "PR was not merged yet"'],
      },
      gateable: {
        summary: "List handed-off spinoffs with verdicts, file coverage, and rebuild targets",
        usage: ["spinoff gateable [--team <name>]"],
        flags: [{ flag: "--team <name>", description: "Filter to projects belonging to a team" }],
        examples: ["spinoff gateable", "spinoff gateable --team core --json"],
        notes: ["Computes rebuild targets from the locked path table and local git diffs.", "Keeps the stored verdict visible and verifies replacement worktrees against the upstream branch."],
      },
      trial: {
        summary: "Run and score blind A/B model trials across paired spinoff builds",
        usage: [
          "spinoff trial start --target <n> --a <model> --b <model> [--range <a-b>] [--name <n>]",
          "spinoff trial status | stop | report",
          "spinoff trial pair <ticket|#pair> [--diffs <dir>]",
          "spinoff trial record <ticket|#pair> (--x <s> --y <s> | --forfeit <X|Y> | --void)",
          "spinoff trial feedback <ticket|#pair> --label <X|Y> --note <t> [--rating <1-5>]",
          "spinoff trial fix <ticket|#pair> --note <t>",
        ],
        flags: [
          { flag: "--target <n>", description: "Number of paired builds in the trial" },
          { flag: "--a <model>", description: "Leg A <provider:model>[#effort]" },
          { flag: "--b <model>", description: "Leg B <provider:model>[#effort]" },
          { flag: "--a-price <csv>", description: "Leg A list prices: in,out,cw,cr per million tokens" },
          { flag: "--b-price <csv>", description: "Leg B list prices: in,out,cw,cr per million tokens" },
          { flag: "--range <a-b>", description: "Complexity range to pair (default 4-6)" },
          { flag: "--tier <tier>", description: "Old alias for its band: 1-3, 4-6 or 7-10" },
          { flag: "--name <name>", description: "Optional trial name" },
          { flag: "--diffs <dir>", description: "Write blind X.diff and Y.diff files into <dir>" },
          { flag: "--x <score>", description: "Blind score for X (0-10, blocked, or partial)" },
          { flag: "--y <score>", description: "Blind score for Y (0-10, blocked, or partial)" },
          { flag: "--notes <file>", description: "JSON scoring notes file for record" },
          { flag: "--forfeit <X|Y>", description: "Score the named stale leg 0" },
          { flag: "--void", description: "Void a pair so it does not count toward target" },
          { flag: "--reason <why>", description: "Reason when voiding a pair" },
          { flag: "--label <X|Y>", description: "Blind label for feedback" },
          { flag: "--rating <1-5>", description: "Owner feedback rating" },
          { flag: "-m, --note <text>", description: "Feedback or fix note" },
        ],
        examples: ["spinoff trial status", "spinoff trial pair APP-12 --diffs /tmp/pair"],
      },
      show: {
        summary: "Display full detail, model, T3 ids, verdict, and brief for one row",
        usage: ["spinoff show <ticket|id>"],
        examples: ["spinoff show APP-12", "spinoff show 42 --json"],
      },
      list: {
        summary: "List spinoff rows with status, launcher, engine, and token totals",
        usage: ["spinoff list [--status <s>] [--team <name>]"],
        flags: [
          { flag: "--status <s>", description: "queued, launching, building, handed-off, landed, or failed" },
          { flag: "--team <name>", description: "Filter to projects belonging to a team" },
        ],
        examples: ["spinoff list", "spinoff list --status building --team core"],
      },
      check: {
        summary: "Record architect and reviewer sheets to pass the pre-dispatch gate",
        usage: ["spinoff check <ref> --architect <json|file> --reviewer <json|file> [--resolutions <json|file>]"],
        flags: [
          { flag: "--architect <j>", description: "Architect readiness JSON or file path (required)" },
          { flag: "--reviewer <j>", description: "Independent reviewer JSON or file path (required; old name --checker)" },
          { flag: "--resolutions <j>", description: "JSON list of resolutions for reviewer questions" },
        ],
        examples: ["spinoff check APP-12 --architect arch.json --reviewer review.json"],
        notes: ["Both sheets accept optional scope version 1. Run spinoff brief to see writes and fallback reasons.", "Exit 0 on go, exit 1 on no-go; --questions-resolved is retired in favor of --resolutions."],
      },
      overlap: {
        summary: "Preview the files a ticket shares with live spinoff rows in its repo, without launching",
        usage: ["spinoff overlap <ticket> [--repo <p|slug>] [--explain-scope] [--json]"],
        flags: [
          { flag: "--repo <p>", description: "The repo to compare in (default: the ticket's live row, else its project)" },
          { flag: "--explain-scope", description: "Explain whether declared scopes can run together without changing the queue" },
          { flag: "--json", description: "Script output: rows, paths and declared_only" },
        ],
        examples: ["spinoff overlap APP-12", "spinoff overlap APP-12 --json"],
        notes: [
          "Compares the ticket's go check files with each live row's files and its pushed branch's diff.",
          "Dispatch prints the same lines, records one overlap decision and launches anyway. Always exits 0.",
        ],
      },
      conflicts: {
        summary: "Test-merge the running builders' pushed branches and list the pairs that do not merge",
        usage: ["spinoff conflicts [--repo <p|slug>] [--json]"],
        flags: [
          { flag: "--repo <p>", description: "Check one repo only (default: every repo with two or more running rows)" },
          { flag: "--json", description: "Script output: conflicts (with pair key and line), unpushed, landed and warnings" },
        ],
        examples: ["spinoff conflicts", "spinoff conflicts --repo omnislash --json"],
        notes: [
          "Checks fetched heads with git merge-tree and reuses unchanged results until hourly reconciliation.",
          "Skips lockfile-only conflicts, unpushed branches and branches already on origin/main; git failures warn.",
          "Exits 0. Role tick posts each pair once to the team's sentinel and pauses its loser.",
        ],
      },
      brief: {
        summary: "Print the launch brief that spinoff would send without launching",
        usage: ["spinoff brief <ticket> [--repo <p>] [--branch <b>] [--brief <path>]"],
        flags: [
          { flag: "--repo <p>", description: "Target repo path or slug" },
          { flag: "--branch <name>", description: "Override derived branch name" },
          { flag: "--brief <path>", description: "Custom brief file or '-'" },
        ],
        examples: ["spinoff brief APP-12"],
      },
      cleanup: {
        summary: "Remove clean, merged builder worktrees and local branches",
        usage: ["spinoff cleanup [--repo <path>] [--dry-run] [--force]"],
        flags: [
          { flag: "--repo <path>", description: "Checkout path to clean" },
          { flag: "--dry-run", description: "Preview removals without deleting anything" },
          { flag: "--force", description: "Also remove dirty/unmerged worktrees (still skips live/leased ones)" },
        ],
        examples: ["spinoff cleanup --dry-run", "spinoff cleanup"],
      },
      sweep: {
        summary: "Delete every worktree on this machine that no live spinoff row holds, dirty ones included",
        usage: ["spinoff sweep [--project <slug>] [--dry-run] [--json]"],
        flags: [
          { flag: "--project <slug>", description: "Sweep one project (default: every project with a checkout on this machine)" },
          { flag: "--dry-run", description: "Print what would be deleted and kept, and change nothing" },
          { flag: "--json", description: "Script output: projects, removed, kept and failed" },
        ],
        examples: ["spinoff sweep --dry-run", "spinoff sweep --project app", "spinoff sweep"],
        notes: [
          "Deletes the folder and its local branch with no stash, push or copy. Remote branches stay.",
          "Keeps a branch in use elsewhere, and every branch when origin/HEAD is not set on an origin remote.",
          "Keeps the worktree of a queued, launching, building or handed-off row, until a handed-off PR ends.",
          "Keeps the main and configured checkouts, locked or leased worktrees and the one it runs from.",
          "Keeps one with a running thread, a thread waiting on a person, a role's thread or a process in it.",
          "Keeps one whose folder is missing: git worktree repair each moved one, then git worktree prune.",
          "If the rows, T3 or the process table cannot be read it deletes nothing and exits 1.",
        ],
      },
      claim: {
        summary: "Server-side atomic claim moving one queued row to launching",
        usage: ["spinoff claim --id <n> [--holder <id>] [--claim-version 1]"],
        flags: [
          { flag: "--id <n>", description: "Spinoff row id (required)" },
          { flag: "--holder <id>", description: "Lease holder id" },
          { flag: "--claim-version 1", description: "Support scoped admission and echo claim_token on stamp" },
        ],
        examples: ["spinoff claim --id 42 --json"],
      },
      stamp: {
        summary: "Server-side stamp recording launch outcome, engine, and T3 ids",
        usage: ["spinoff stamp --id <n> --outcome launched|failed [--worktree <p>] [--engine <e>] [flags]"],
        flags: [
          { flag: "--id <n>", description: "Spinoff row id (required)" },
          { flag: "--outcome <o>", description: "launched or failed (required)" },
          { flag: "--claim-token <token>", description: "Generation returned by a versioned claim" },
          { flag: "--worktree <dir>", description: "Worktree path" },
          { flag: "--base-sha <sha>", description: "Base commit SHA" },
          { flag: "--launcher <l>", description: "Launcher name" },
          { flag: "--session <id>", description: "Harness session id" },
          { flag: "--engine <eng>", description: "Harness engine (claude or opencode)" },
          { flag: "--t3-thread <id>", description: "T3 thread id" },
          { flag: "--t3-run <id>", description: "T3 run id" },
          { flag: "--t3-host <url>", description: "The T3 the launch reached (default: this machine's, with --t3-thread; none over ssh)" },
          { flag: "--model <id>", description: "Resolved model id" },
          { flag: "--effort <text>", description: "Stamped effort description" },
          { flag: "--raised", description: "Legacy flag, accepted without changing complexity" },
          { flag: "--error <msg>", description: "Error text when --outcome failed" },
          { flag: "-m, --note <why>", description: "Note recorded on the ticket trail" },
        ],
        examples: ["spinoff stamp --id 42 --outcome launched --engine claude --t3-thread t1"],
      },
      land: {
        summary: "Server-side write marking a building/handed-off row landed with tokens",
        usage: ["spinoff land --id <n> [--total-tokens <n>] [--pr-url <url>] [--note <why>]"],
        flags: [
          { flag: "--id <n>", description: "Spinoff row id (required)" },
          { flag: "--input-tokens <n>", description: "Input token count" },
          { flag: "--output-tokens <n>", description: "Output token count" },
          { flag: "--cache-creation-tokens <n>", description: "Cache creation token count" },
          { flag: "--cache-read-tokens <n>", description: "Cache read token count" },
          { flag: "--total-tokens <n>", description: "Total token count" },
          { flag: "--pr-url <url>", description: "Merged PR recorded on the landed event (else read with gh)" },
          { flag: "-m, --note <why>", description: "Note recorded on the ticket trail" },
        ],
        examples: ["spinoff land --id 42 --total-tokens 120000"],
      },
      tokens: {
        summary: "Backfill missing token totals on landed rows from local transcripts",
        usage: ["spinoff tokens backfill [--since <date>] [--dry-run]"],
        flags: [
          { flag: "--since <date>", description: "Only rows launched on/after YYYY-MM-DD" },
          { flag: "--dry-run", description: "Preview recoverable token counts without writing" },
        ],
        examples: ["spinoff tokens backfill --dry-run"],
      },
      reclaim: {
        summary: "Reclaim rows whose launch claim lease lapsed before stamping",
        usage: ["spinoff reclaim"],
        examples: ["spinoff reclaim"],
      },
    },
    flags: [
      { flag: "--repo <p>", description: "Repo path or org/name slug (defaults to ticket project, else cwd)" },
      { flag: "--branch <name>", description: "Explicit git branch name" },
      { flag: "--worktree <dir>", description: "Existing worktree checkout path" },
      { flag: "--launcher <l>", description: "Launcher override (only t3 is routable)" },
      { flag: "--complexity <n>", description: "Difficulty 1-10 selects the builder range (default 5), independent of priority" },
      { flag: "--tier <tier>", description: "Old alias: simple=2, medium=5, complex=8; not with --complexity" },
      { flag: "--model <m>", description: "[provider:]model for this dispatch only, over the profile" },
      { flag: "--effort <lvl>", description: "low, medium, high, xhigh, or max; refused when the model can't take it" },
      { flag: "--opus-high <q>", description: "Owner ask quote required for Opus at high+ effort" },
      { flag: "--brief <path>", description: "Custom brief file or '-' for stdin" },
      { flag: "-m, --note <why>", description: "Complexity rationale recorded on the Decisions trail" },
      { flag: "--holder <id>", description: "Dispatch under an existing lease holder" },
      { flag: "--no-check <why>", description: "Override the drilled-ticket dispatch gate" },
      { flag: "--no-flake-slot <w>", description: "Launch a flake ticket without taking the flake:slot lease" },
      { flag: "--parallel <why>", description: "Skip repo slot by default. Reason goes on the trail. Scoped admission still applies" },
      { flag: "--over-usage <why>", description: "Override the >=98% weekly usage gate (terminal only)" },
      { flag: "--no-pace <why>", description: "Dispatch below high while usage runs ahead of the week; on the trail" },
      { flag: "--allow-paused <w>", description: "Dispatch a paused or archived project's ticket; the reason goes on the trail" },
      { flag: "--no-trial", description: "Run a single build while a model trial is active" },
      { flag: "--sha <sha>", description: "Pin a demo ticket's worktree at this commit (default origin/main)" },
      { flag: "--before <sha>", description: "Add a demo's before copy at this commit (ports: demo_env_by_repo)" },
    ],
    examples: [
      "spinoff APP-12 --complexity 5",
      "spinoff APP-12 --model claude-haiku-5-5 --effort high",
      "spinoff gateable --team core",
      "spinoff handoff APP-12 --tier-fit right --tier-fit-why 'Clean fit'",
    ],
    notes: [
      "Enqueues, claims, opens/adopts a T3 thread, and stamps in one command.",
      "Flake tickets take the machine-wide flake:slot lease unless --no-flake-slot is passed.",
      "By default, other tickets take repo:<project id>. A held project needs --parallel.",
      "Enabled projects decide by scope. --parallel cannot bypass admission.",
      "--model is for that row only and skips a trial; a model T3 can't serve is refused before any row.",
    ],
  },

  agent: {
    section: "Spinoffs & Agents",
    summary: "Register agent status, send heartbeats, check liveness, and finish runs",
    usage: [
      "agent register [flags]",
      "agent heartbeat <id>",
      "agent active [--within <min>]",
      "agent done <id> [--no-lease] [--note <why>]",
    ],
    subcommands: {
      register: {
        summary: "Write agent registry status and claim ticket/worktree leases",
        usage: ["agent register [--id <id>] [--ticket <ref>] [--status <s>] [--note <text>] [flags]"],
        flags: [
          { flag: "--id <id>", description: "Builder or role agent id (e.g. branch name)" },
          { flag: "--ticket <ref>", description: "Ticket ref to claim ticket:<ref> lease" },
          { flag: "--worktree <dir>", description: "Worktree path to claim worktree:<dir> lease" },
          { flag: "--branch <name>", description: "Git branch name" },
          { flag: "--status <s>", description: "planning, working, readying, needs-human, or blocked" },
          { flag: "-m, --note <text>", description: "Short status payload or question for needs-human" },
          { flag: "--launcher <l>", description: "Where the agent lives (t3)" },
          { flag: "--session <id>", description: "Harness session or T3 thread id" },
          { flag: "--ttl <sec>", description: "Lease TTL in seconds" },
          { flag: "--holder <id>", description: "Register under an existing compatible lease holder" },
          { flag: "--no-lease", description: "Skip acquiring ticket/worktree leases" },
          { flag: "--spawn-failed", description: "Report a launch that produced no session" },
        ],
        examples: ['agent register --id app-12 --ticket APP-12 --status working --note "Building"'],
        notes: [
          "Register ≠ launch: writes registry state only; only 'ob spinoff' launches agents.",
          "On a T3 thread, --status needs-human prefixes the thread title with 🙋.",
        ],
      },
      heartbeat: {
        summary: "Refresh an agent's row TTL and its live leases",
        usage: ["agent heartbeat <id>"],
        examples: ["agent heartbeat app-12"],
      },
      active: {
        summary: "Report whether any agent heartbeated within a recent window",
        usage: ["agent active [--within <min>]"],
        flags: [{ flag: "--within <min>", description: "Liveness window in minutes (default 20)" }],
        examples: ["agent active", "agent active --within 15 --json"],
      },
      done: {
        summary: "Clear an agent row and release leases it acquired",
        usage: ["agent done <id> [--no-lease] [--note <why>]"],
        flags: [
          { flag: "--no-lease", description: "Clear the registry row without releasing leases" },
          { flag: "-m, --note <why>", description: "Note recorded on the ticket trail" },
        ],
        examples: ["agent done app-12"],
        notes: ["Never releases an inherited architect hold."],
      },
    },
    examples: ['agent register --id app-12 --status working --note "Running tests"', "agent active --within 15"],
  },

  agents: {
    section: "Spinoffs & Agents",
    summary: "List active agents across launchers or reset registry state",
    usage: ["agents [--all]", "agents reset [--dry-run]"],
    subcommands: {
      reset: {
        summary: "WIPE the agent registry and release every lease (no --yes prompt)",
        usage: ["agents reset [--dry-run]"],
        flags: [{ flag: "--dry-run", description: "Preview every agent and lease that would be cleared" }],
        examples: ["agents reset --dry-run", "agents reset"],
        notes: [
          "Bare 'agents reset' mutates immediately with no --yes confirmation.",
          "Live processes stay up; spinoff rows, items, and worktrees are untouched.",
        ],
      },
    },
    flags: [{ flag: "--all", description: "Include expired agent rows" }],
    examples: ["agents", "agents --all", "agents reset --dry-run"],
  },

  inflight: {
    section: "Spinoffs & Agents",
    summary: "List live builders and ticket and repo leases, with user and age",
    usage: ["inflight [--project <p>] [--json]"],
    flags: [{ flag: "--project <p>", description: "Only this project's builders and leases (key, id or name)" }],
    examples: ["inflight", "inflight --project os", "inflight --json"],
    notes: [
      "A read: it changes no lease and no row.",
      "Over the API it lists only the projects your token is granted.",
      "User is who dispatched the build, or 'owner'; a lease takes it from the build that holds it.",
    ],
  },

  lease: {
    section: "Spinoffs & Agents",
    summary: "Acquire, run commands under, heartbeat, and release resource leases",
    usage: ["lease [status]", "lease <subcommand> [args]"],
    subcommands: {
      status: {
        summary: "List held and recently expired leases",
        usage: ["lease [status]"],
        examples: ["lease status"],
      },
      acquire: {
        summary: "Acquire a TTL mutex on a resource key",
        usage: ["lease acquire <resource> [--ttl <sec>] [--wait] [--holder <id>]"],
        flags: [
          { flag: "--ttl <sec>", description: "Lease duration in seconds (default 1200)" },
          { flag: "--wait", description: "Wait until the resource is free" },
          { flag: "--holder <id>", description: "Stable holder id (default <pid>@<host>)" },
        ],
        examples: ["lease acquire ticket:APP-12 --holder architect-core --ttl 1800"],
        notes: ["Key classes: ticket:, worktree:, port:, app:, spinoff:, cpu:, flake:slot, repo:."],
      },
      run: {
        summary: "Hold a lease (or TaskSlash slot) while running a command",
        usage: ["lease run <resource> [--holder <id>] [--ttl <sec>] [--max <sec>] -- <command...>"],
        flags: [
          { flag: "--holder <id>", description: "Stable holder id" },
          { flag: "--ttl <sec>", description: "Lease TTL in seconds (default 300)" },
          { flag: "--max <sec>", description: "Maximum runtime cap in seconds (1-600 for cpu:*)" },
        ],
        examples: ["lease run cpu:browser -- bunx playwright test"],
        notes: [
          "Always releases on exit or signal; cpu:* runs cap at 10m and use TaskSlash when available.",
          "Escapes finite RLIMIT_RTTIME via systemd-run when needed (OB_LEASE_RUN_ESCAPE=0 disables).",
        ],
      },
      heartbeat: {
        summary: "Extend a live lease you currently hold",
        usage: ["lease heartbeat <resource> [--holder <id>]"],
        flags: [{ flag: "--holder <id>", description: "Holder id used when acquiring" }],
        examples: ["lease heartbeat ticket:APP-12 --holder app-12"],
      },
      release: {
        summary: "Release a lease held by --holder (or force-break a dead holder)",
        usage: ["lease release <resource> [--holder <id>] [--force] [--note <why>]"],
        flags: [
          { flag: "--holder <id>", description: "Must match the --holder used on acquire" },
          { flag: "--force", description: "Break a live hold belonging to a dead session" },
          { flag: "-m, --note <why>", description: "Record forced release reason on the ticket trail" },
        ],
        examples: ["lease release port:5100 --holder app-12"],
      },
    },
    examples: ["lease status", "lease run cpu:browser -- bunx playwright test"],
  },

  ports: {
    section: "Spinoffs & Agents",
    summary: "Inspect or claim a LAN dev server port in 5100-5199",
    usage: ["ports [--all]", "ports next [--holder <id>] [--ticket <ref>] [--ttl <sec>]"],
    subcommands: {
      next: {
        summary: "Lease the lowest free port and print its LAN URL",
        usage: ["ports next [--holder <id>] [--ticket <ref>] [--ttl <sec>]"],
        flags: [
          { flag: "--holder <id>", description: "Lease holder id (defaults to lowercase --ticket)" },
          { flag: "--ticket <ref>", description: "Ticket ref to derive holder id" },
          { flag: "--ttl <sec>", description: "Lease TTL in seconds (default 28800)" },
        ],
        examples: ["ports next -q --holder app-12"],
        notes: ["Start dev servers with --host --port $PORT --strictPort so LAN devices can reach them."],
      },
    },
    flags: [{ flag: "--all", description: "List every port instead of collapsing free ranges" }],
    examples: ["ports", "ports next --holder app-12"],
  },

  // --- T3 & Teams ---
  t3: {
    section: "T3 & Teams",
    summary: "Manage T3 Code auth, teams, role threads, broadcasts, and status",
    usage: ["t3 [doctor]", "t3 <subcommand> [args]"],
    subcommands: {
      doctor: {
        summary: "Check T3 server reachability, auth, projects, and providers",
        usage: ["t3 [doctor]"],
        examples: ["t3 doctor"],
      },
      login: {
        summary: "Mint or renew the local T3 MCP OAuth credential",
        usage: ["t3 login [--ttl <ttl>] [--access <level>] [--base-url <url>]"],
        flags: [
          { flag: "--ttl <ttl>", description: "Requested token TTL" },
          { flag: "--access <level>", description: "MCP access level (default full-access)" },
          { flag: "--base-url <url>", description: "Non-default T3 server base URL" },
        ],
        examples: ["t3 login"],
      },
      team: {
        summary: "Create, edit and inspect project teams",
        usage: [
          "t3 team add <name> [--projects <a,b>] [--icon <e>] [--display-name <t>]",
          "t3 team edit <name> [--icon <e>] [--display-name <t>] [--machines <a,b>]",
          "t3 team join <name> <project>... | t3 team move <project> <team>",
          "t3 team group-open <name> [--json]",
          "t3 team list | t3 team show <name> [--preview-groups] | t3 team rm <name> [--force]",
          "t3 team home <team>",
        ],
        flags: [
          { flag: "--preview-groups", description: "Show proposed local T3 grouping and skip reasons without changing threads" },
          { flag: "--projects <csv>", description: "Initial member projects for team add" },
          { flag: "--icon <emoji>", description: "Team icon label" },
          { flag: "--display-name <t>", description: "Team display name" },
          { flag: "--machines <a,b>", description: "Machines (hostnames) the team's role runs may open on; '' for any" },
          { flag: "--force", description: "Remove a memberless team that has threads bound (clears threads, role rows)" },
        ],
        examples: [
          "t3 team list",
          "t3 team move web core",
          "t3 team edit core --machines omarchy,macbook-air",
          "t3 team home core",
        ],
        notes: [
          "home makes or updates the team's home repo, ~/dev/<team>/home, and adds it to T3 as a project",
          "Run home again after a member joins or moves; leave is refused, and rm refuses while the team has members",
          "New role runs open in the team's home; with no home, in the cwd's checkout",
          "From inside a team home, a team with no usable home gets a member project's checkout",
        ],
      },
      architect: {
        summary: "Deprecated alias of `role start`: open or adopt a team's architect run",
        usage: ["t3 architect [<team>] [--thread <id>]"],
        flags: [{ flag: "--thread <id>", description: "Adopt an existing live T3 thread as the open run" }],
        examples: ["t3 architect core", "t3 architect --thread mcp:launch:abc"],
      },
      sentinel: {
        summary: "Deprecated alias of `role start` and `role end`: a team's sentinel run",
        usage: ["t3 sentinel <team> [--thread <id>]", "t3 sentinel <team> --remove"],
        flags: [
          { flag: "--thread <id>", description: "Adopt an existing live T3 thread as the open run" },
          { flag: "--remove", description: "End the sentinel's open run and unpin its thread" },
        ],
        examples: ["t3 sentinel core", "t3 sentinel core --remove"],
      },
      muse: {
        summary: "Deprecated alias of `role start` and `role end`: a team's muse run",
        usage: ["t3 muse <team> [--thread <id>]", "t3 muse <team> --remove"],
        flags: [
          { flag: "--thread <id>", description: "Adopt an existing live T3 thread as the open run" },
          { flag: "--remove", description: "End the muse's open run and unpin its thread" },
        ],
        examples: ["t3 muse core", "t3 muse core --remove"],
      },
      broadcast: {
        summary: "Queue one message to all active architects or all active threads",
        usage: [
          't3 broadcast architects "<msg>" [--message-file <path>] [--dry-run]',
          't3 broadcast threads "<msg>" [--message-file <path>] [--dry-run]',
        ],
        flags: [
          { flag: "--message-file <p>", description: "Read broadcast message from a file" },
          { flag: "--dry-run", description: "List recipients without sending" },
        ],
        examples: ['t3 broadcast architects "Freeze merges for deploy" --dry-run'],
      },
      night: {
        summary: "Queue the good-night note (stop at the next checkpoint) to every active thread",
        usage: ["t3 night [--dry-run]"],
        flags: [{ flag: "--dry-run", description: "List recipients without sending" }],
        examples: ["t3 night --dry-run", "t3 night"],
        notes: ["Refused (exit 2) while good night is off: run ob night start first. A re-run delivers once per thread."],
      },
      "settle-sweep": {
        summary: "Settle every unsettled T3 thread whose work is over, in every T3 project",
        usage: ["t3 settle-sweep [--dry-run]"],
        flags: [{ flag: "--dry-run", description: "List what would be settled and what is kept, settle nothing" }],
        examples: ["t3 settle-sweep --dry-run", "t3 settle-sweep"],
      },
      status: {
        summary: "Show T3 health, active threads, and threads needing attention",
        usage: ["t3 status"],
        examples: ["t3 status", "t3 status --json"],
      },
      projects: {
        summary: "List live registered T3 projects and default models",
        usage: ["t3 projects"],
        examples: ["t3 projects"],
      },
      tree: {
        summary: "Display the T3 thread hierarchy joined to ob tickets and roles",
        usage: ["t3 tree [--subagents]"],
        flags: [{ flag: "--subagents", description: "Include delegated subagent child threads" }],
        examples: ["t3 tree", "t3 tree --subagents"],
      },
      open: {
        summary: "Resolve a ticket or thread id and print its t3-thread:// link",
        usage: ["t3 open <ticket|thread-id>"],
        examples: ["t3 open APP-12 -q"],
      },
    },
    examples: ["t3 doctor", "t3 status", "t3 team list"],
    notes: ["Every t3 subcommand refuses flags it does not read with exit 2."],
  },

  role: {
    section: "T3 & Teams",
    summary: "Manage role runs, activity, briefs, notes, steps, and ticks",
    usage: ["role <subcommand> [args]"],
    subcommands: {
      start: {
        summary: "Reuse or start the single live run for a team role",
        usage: ["role start <team> <architect|sentinel|muse>"],
        examples: ["role start core architect"],
      },
      status: {
        summary: "Show open role runs, live T3 status, and last context size",
        usage: ["role status <team> [<role>]"],
        examples: ["role status core", "role status core sentinel --json"],
      },
      end: {
        summary: "Settle and unpin a role run's thread and release its lease",
        usage: ["role end <team> <role> [--reason idle|context|gone|manual|superseded]"],
        flags: [{ flag: "--reason <r>", description: "End reason: idle, context, gone, manual (default), superseded" }],
        examples: ["role end core architect --reason manual", "role end core architect --reason context"],
        notes: ["Context ends the run. New work or an explicit start wakes the architect with the saved note."],
      },
      activity: {
        summary: "Read a team's work revision and architect idle status",
        usage: ["role activity <team> architect [--json]"],
        examples: ["role activity core architect"],
      },
      idle: {
        summary: "Report the architect idle at the revision you observed",
        usage: ["role idle <team> architect <observed-revision> [--json]"],
        examples: ["role idle core architect 0"],
        notes: ["Pass the revision from role activity as decimal digits (0 through 2147483647).",
          "If work arrived after your observation, the command exits 1 and asks you to read activity again."],
      },
      brief: {
        summary: "Print the computed start brief for a team role",
        usage: ["role brief <team> <role> [--peek]"],
        flags: [{ flag: "--peek", description: "Print the waiting successor note without marking it shown" }],
        examples: ["role brief core architect --peek"],
      },
      note: {
        summary: "Store a capped successor note (<=40 lines, <=4000 chars) on the role run",
        usage: ['role note <team> <role> (--body "<text>" | --body-file <path>)'],
        flags: [
          { flag: "--body <text>", description: "Successor note text" },
          { flag: "--body-file <p>", description: "Read successor note from a file" },
        ],
        examples: ["role note core architect --body-file note.md"],
      },
      next: {
        summary: "Store, list or close a role's planned next steps",
        usage: [
          "role next <team> <role>",
          'role next <team> <role> add "<step>" [--ticket <ref>]',
          'role next <team> <role> done <id> [--note "<text>"]',
          'role next <team> <role> drop <id> --note "<why>"',
        ],
        flags: [
          { flag: "--ticket <ref>", description: "The ticket the step is about (add)" },
          { flag: "--note <text>", description: "Why the step closed (done; required for drop)" },
        ],
        examples: ['role next core architect add "check the open branches for conflicts" --ticket APP-12', "role next core architect", "role next core architect done 3"],
        notes: [
          "A step is one line, at most 300 characters. -q on add prints its id.",
          "The start brief lists every open step under Planned next steps until it is closed.",
          "role tick sends due steps as one inbox message: to a role with no open run (it starts one),",
          "or to a quiet run 15 minutes after its last turn. A step goes to at most 2 runs.",
          "Nothing is sent under the good-night lock.",
          "Closing another role's or team's step, or a closed one, exits 1.",
        ],
      },
      tick: {
        summary: "Run one pass: due scheduled jobs, stale builders, flakes, idle repos, conflicts, quiet runs",
        usage: ["role tick [--team <t>[,<t>...]]"],
        flags: [{ flag: "--team <csv>", description: "Limit tick pass to named team(s)" }],
        examples: ["role tick", "role tick --team core"],
        notes: [
          "Context rotation starts the next architect immediately. Next eligible tick retries a refusal once.",
          "A conflicting pair's loser (lower priority; at equal priority the later row) is stopped and told to wait.",
          "On resume, check the refreshed target and rebase only for a proven conflict.",
          "A resumed pair that conflicts again on new commits is posted and paused again; an unchanged pair is not.",
          "First it claims due `ob schedule` jobs; a role job's prompt goes to that role's inbox, delivered now.",
          "A command job for this host (or any) runs here: sh -c in its cwd, 5 minutes at most, last 4000 chars kept.",
          "A failing job never stops the tick. --json prints {teams, schedules}.",
        ],
      },
    },
    examples: ["role status core", "role brief core architect --peek", "role next core architect", "role tick"],
  },

  send: {
    section: "T3 & Teams",
    summary: "Store a message in a team role's inbox and deliver it to its run",
    usage: ['send <team> <role> "<text>" [--body-file <path>] [--from <id>] [--no-deliver]'],
    flags: [
      { flag: "--body-file <p>", description: "Read message text from a local file" },
      { flag: "--from <id>", description: "Sender identifier (default owner)" },
      { flag: "--no-deliver", description: "Store in inbox without delivering or starting a run" },
    ],
    examples: ['send core architect "Prioritize APP-12 next"'],
    notes: ["Role must be architect or a bound role on the team.", "A run that is ending gets nothing: the message stays stored and the next role tick delivers it (exit 0)."],
  },

  inbox: {
    section: "T3 & Teams",
    summary: "List or mark read messages in a team role's inbox",
    usage: [
      "inbox <team> <role> [--all]",
      "inbox <team> <role> --read <id> [<id>...] --by <run|agent-id>",
    ],
    flags: [
      { flag: "--all", description: "Include read and withdrawn messages" },
      { flag: "--read <id>", description: "First message id to mark read (more follow positionally)" },
      { flag: "--by <id>", description: "Reader run or agent id (required with --read)" },
    ],
    examples: ["inbox core architect", "inbox core architect --read 10 11 --by role-run-5"],
  },

  // --- Reviews & Models ---
  review: {
    section: "Reviews & Models",
    summary: "Run a ticket's skeptical review; configure its readers per complexity",
    usage: ["review run <ticket> [--complexity <1-10>] [--answers <file>]", "review readers [--complexity <1-10>]", "review readers set|rm|range ..."],
    subcommands: {
      run: {
        summary: "Check reviewer startup, run the gate and review with conditional escalation",
        usage: ["review run <ticket> [--complexity <1-10>] [--json]", "review run <ticket> --answers <file>"],
        flags: [
          { flag: "--complexity <n>", description: "The row's score (default: `ob spinoff show`'s, else 5); picks the round-1 reader" },
          { flag: "--answers <file>", description: "The rebuttal round: '## <leg>' sections of fixed:/rebutted: answers to the previous round" },
          { flag: "--json", description: "Print the run record" },
        ],
        examples: ["review run <ticket>", "review run <ticket> --answers answers.md"],
        notes: [
          "Mark reviewing (best effort), resolve complexity, validate the round and probe each required reader.",
          "Readers must acknowledge a no-tools prompt within 30s or a shorter leg limit. No probe records.",
          "Run `ob gate run` (stop on red), build the diff and start a fresh review with the checked reader.",
          "Escalates on a failed leg, no score, a wrong, an unproven or a score under 8, to one more reader.",
          "The extra reader is Opus only, never neon or a fallback: another Opus reader, else a second seat (opus-2).",
          "Legs run through review-leg.ts with OB_REVIEW_RUN_ID; tokens are read back from review-legs.jsonl.",
          "Briefs and findings: <git dir>/ob-review/<ticket>/<run id>/. Records: review-runs.jsonl.",
        ],
      },
      readers: {
        summary: "List or edit skeptical-review readers and the complexity ranges they run on",
        usage: [
          "review readers [--complexity <1-10>]",
          "review readers set <leg> --model <id>",
          "review readers rm <leg>",
          "review readers range <from-to> <leg>...",
        ],
        flags: [
          { flag: "--complexity <n>", description: "The readers a row scored n runs (the range covering n)" },
          { flag: "--tier <tier>", description: "Old spelling: simple, medium, complex read as scores 2, 5, 8" },
          { flag: "--model <id>", description: "Bare model id or a model prefixed with claude:, claudeAgent:, antigravity: or codex:" },
        ],
        examples: [
          "review readers --complexity 7 -q",
          "review readers set opus --model claude-opus-5-5",
          "review readers range 4-6 opus",
        ],
        notes: [
          "The ranges cover 1-10 with no gap and no overlap; a range you set is carved out of the ones it overlaps.",
          "'tier <simple|medium|complex>' is the old spelling of the ranges 1-3, 4-6 and 7-10, kept for one release.",
          "Default when unset: opus on every score, no fallback (readers are Opus only).",
        ],
      },
    },
    examples: ["review run <ticket>", "review readers", "review readers --complexity 5 -q"],
  },

  machine: {
    section: "System",
    summary: "Audit rows against the lifecycle machines, read-only",
    usage: ["machine audit [--json] [--since <date>] [--stale-days N]"],
    subcommands: {
      audit: {
        summary: "List unresolvable statuses, stale spinoff rows and would-refuse events",
        usage: ["machine audit [--json] [--since <date>] [--stale-days N]"],
        flags: [
          { flag: "--since <date>", description: "Would-refuse events from this date or ISO time (default 7 days ago)" },
          { flag: "--stale-days <n>", description: "A launching/launched row unmoved this many days is stale (default 7)" },
          { flag: "--json", description: "Print {unresolvable, stale, wouldRefuse}" },
        ],
        examples: ["machine audit", "machine audit --stale-days 14 --since 2026-11-01 --json"],
        notes: ["Changes nothing and always exits 0."],
      },
    },
    examples: ["machine audit"],
  },

  "review-miss": {
    section: "Reviews & Models",
    summary: "Log and rank defects missed during code review",
    usage: ['review-miss add --pr <url> --class <tag> "<finding>"', "review-miss top [--scope <s>]"],
    subcommands: {
      add: {
        summary: "Record a review miss against a PR and defect class",
        usage: ['review-miss add --pr <url> --class <tag> "<finding>"'],
        flags: [
          { flag: "--pr <url>", description: "Pull request URL" },
          { flag: "--class <tag>", description: "Defect classification tag" },
        ],
        examples: ['review-miss add --pr https://github.com/org/repo/pull/9 --class race "Missing lock"'],
      },
      top: {
        summary: "Show most frequent review-miss classes",
        usage: ["review-miss top [--scope <scope>]"],
        flags: [{ flag: "--scope <scope>", description: "Optional scope filter" }],
        examples: ["review-miss top"],
      },
    },
    examples: ["review-miss top"],
  },

  tournament: {
    section: "Reviews & Models",
    summary: "Run and record blind persona-scored candidate tournaments",
    usage: ["tournament <subcommand> [args]"],
    subcommands: {
      add: {
        summary: "Create a new tournament with scoring criteria",
        usage: ["tournament add --subject <text> --repo <slug> --criteria <a,b,...> [--ref <ticket>]"],
        flags: [
          { flag: "--subject <text>", description: "Tournament subject (required)" },
          { flag: "--repo <slug>", description: "Repository slug (required)" },
          { flag: "--criteria <csv>", description: "Comma-separated scoring criteria (required)" },
          { flag: "--ref <ticket>", description: "Optional related ticket ref" },
        ],
        examples: ['tournament add --subject "Hero layout" --repo site --criteria clarity,hierarchy'],
      },
      candidate: {
        summary: "Register or update a tournament candidate and its images",
        usage: ["tournament candidate <id> <key> [--label <t>] [--image <path>]... [--revises <key>]"],
        flags: [
          { flag: "--label <text>", description: "Human label for the candidate" },
          { flag: "--image <path>", description: "Repo-relative image path (repeatable)" },
          { flag: "--revises <key>", description: "Prior candidate key this one revises" },
        ],
        examples: ['tournament candidate 1 a --label "Warm card" --image shots/a.png'],
      },
      record: {
        summary: "Validate and store one match JSON result file",
        usage: ["tournament record <id> --match <file> [--replace]"],
        flags: [
          { flag: "--match <file>", description: "Path to match result JSON file (required)" },
          { flag: "--replace", description: "Overwrite an existing match with the same name" },
        ],
        examples: ["tournament record 1 --match round1.json"],
      },
      pick: {
        summary: "Record the owner's final pick between finalists",
        usage: ["tournament pick <id> <candidate> [--note <why>]"],
        flags: [{ flag: "-m, --note <why>", description: "Optional rationale for the pick" }],
        examples: ['tournament pick 1 b --note "Stronger hierarchy"'],
      },
      list: {
        summary: "List tournaments",
        usage: ["tournament list [--repo <slug>]"],
        flags: [{ flag: "--repo <slug>", description: "Filter by repository slug" }],
        examples: ["tournament list"],
      },
      show: {
        summary: "Show tournament criteria, candidates, matches, and finalists",
        usage: ["tournament show <id>"],
        examples: ["tournament show 1 --json"],
      },
    },
    examples: ["tournament list", "tournament show 1"],
  },

  models: {
    section: "Reviews & Models",
    summary: "Which model runs every use: routes, profiles, chains, review readers",
    usage: ["models [show|get|set|unset|use|reader|sync-favorites|list|init|legs]"],
    subcommands: {
      show: {
        summary: "Print the active profile and every route, labelled local, server or default",
        usage: ["models [show] [--json]"],
        examples: ["models show", "models show --json"],
      },
      get: {
        summary: "Print the model a route runs now (first chain entry under its weekly limit)",
        usage: ["models get <route>"],
        examples: ["models get sweep.first", "models get builder.4-6"],
      },
      set: {
        summary: "Set a fallback chain and shared effort. An unchanged chain keeps its per-model efforts",
        usage: ["models set <route> <model>[,<model>...] [--effort <level>] [--profile <p>]"],
        flags: [
          { flag: "--effort <level>", description: "low, medium, high, xhigh or max" },
          { flag: "--profile <p>", description: "The profile to write (default: the active one, else 'default')" },
        ],
        examples: ["models set builder.4-6 claudeAgent:claude-opus-5-5,antigravity:gemini-4-neon", "models set job.nightly claude-haiku-5-5 --effort low"],
      },
      unset: {
        summary: "Remove a route from a server profile (it falls back to its default)",
        usage: ["models unset <route> [--profile <p>]"],
        examples: ["models unset builder.4-6"],
      },
      use: {
        summary: "Make a profile active on the server (a local active wins on its machine)",
        usage: ["models use <profile>"],
        examples: ["models use claude"],
      },
      reader: {
        summary: "Add or remove a review reader, or set the readers a complexity range runs",
        usage: ["models reader add <leg> <model>", "models reader remove <leg>", "models reader range <from-to> <leg>... (old: reader tier <tier>)"],
        flags: [{ flag: "--profile <p>", description: "The profile to write (default: the active one)" }],
        examples: ["models reader add glm glm-5.3-flash", "models reader range 1-3 glm"],
      },
      "sync-favorites": {
        summary: "Store this machine's T3 favourite models on the server",
        usage: ["models sync-favorites [--json]"],
        examples: ["models sync-favorites"],
      },
      list: {
        summary: "List this machine's models-file profiles and mark its active one",
        usage: ["models list"],
        examples: ["models list"],
      },
      init: {
        summary: "Copy models.example.jsonc to ~/.config/ob/models.jsonc",
        usage: ["models init"],
        examples: ["models init"],
      },
      legs: {
        summary: "Summarize skeptical-review leg latency, failures, and timeouts",
        usage: ["models legs [--days <n>]"],
        flags: [{ flag: "--days <n>", description: "Trailing UTC days to include (default 14)" }],
        examples: ["models legs --days 7"],
      },
    },
    examples: ["models show", "models get sweep.first", "models use claude", "models legs"],
    notes: [
      "Builder routes: builder.<from>-<to>, covering 1-10; builder.simple|medium|complex read 1-3, 4-6, 7-10.",
      "The dashboard's Models page edits, splits and merges the builder and review ranges as rows.",
      "Routes: builder.*, reviewer, role.<role>, sweep.first|escalate, subagent.explore|fixup, job.<name>.",
      "Precedence: the local models file, then the server's model_routes, then the default.",
      "builder.* and role.* routes need <provider>:<model>: set refuses a bare id, show flags one stored.",
      "Builder routes advance on quota errors or explicit provider outages or timeouts before work starts.",
      "A T3 transport timeout never advances the route. --model stays single-shot.",
      "On a client, reads and writes go to the API server; OB_MODELS_FILE moves the local file.",
    ],
  },
  "signin": { section: "System", summary: "Approve a command line session in Projects", usage: ["signin"] },
  "whoami": { section: "System", summary: "Show your signed-in identity", usage: ["whoami"] },
  "signout": { section: "System", summary: "Revoke this command line session", usage: ["signout"] },
  "review-intake": { section: "System", summary: "Review an Intake revision as the signed-in person", usage: ["review-intake <review-json>"] },
  "api-token": {
    section: "System",
    summary: "Issue, list and revoke read-only API tokens scoped to named projects",
    usage: ["api-token add|list|revoke"],
    subcommands: {
      add: {
        summary: "Issue a token for <user>, printed once; only its sha256 is kept",
        usage: ["api-token add <user> --project <p>[,<p>...] [--thread <id>[,<id>...]]"],
        flags: [
          { flag: "--project <p>[,<p>...]", description: "The projects the token reaches (names or ids)" },
          { flag: "--thread <id>[,<id>...]", description: "T3 threads the user may dispatch from; outranks other users' claims, not owner rows" },
        ],
        examples: ["api-token add alice --project omnislash", "api-token add alice --project omnislash --thread 7f3c2a"],
      },
      list: {
        summary: "Print each scoped user with its projects and families (never a hash)",
        usage: ["api-token list [--json]"],
        examples: ["api-token list", "api-token list --json"],
      },
      revoke: {
        summary: "Remove a user's token and list the project secrets they read, to rotate",
        usage: ["api-token revoke <user>"],
        examples: ["api-token revoke alice"],
      },
    },
    notes: [
      "File: ~/.ob_api_tokens.json (OB_API_TOKENS_FILE moves it), mode 0600 or every scoped token is refused.",
      "GET only on items, next, search and projects, filtered to its projects; other routes are 403.",
      "Runs on this machine only: the API host reads the file on every request.",
    ],
  },

  "project-move": {
    section: "System",
    summary: "Move whole projects from this server's database to another server's",
    usage: ["project-move export|import|verify|archive"],
    subcommands: {
      export: {
        summary: "Write the projects' rows to <dir>, one JSON file per table plus manifest.json",
        usage: ["project-move export <project>... --out <dir>"],
        flags: [{ flag: "--out <dir>", description: "A new directory for the table files, the manifest and the reports" }],
        examples: ["project-move export web api --out ~/moves/web"],
        notes: [
          "Refuses, naming each project and writing only its report, unless every project is moving,",
          "none has a pending, launching or launched build row and none holds a project secret.",
          "A link from a moved item to one that stays is dropped and named in the report.",
        ],
      },
      import: {
        summary: "Load an export into this server's database in one transaction",
        usage: ["project-move import <dir>"],
        examples: ["project-move import ~/moves/web"],
        notes: [
          "Refuses, writing nothing, when a row is already here, naming the table and the first 20 keys.",
          "A tag this server already has is reused by name; every identity sequence is moved past the new rows.",
          "The projects become active here.",
        ],
      },
      verify: {
        summary: "Compare this server's rows with the manifest, table by table; exits 1 on a mismatch",
        usage: ["project-move verify <dir>"],
        examples: ["project-move verify ~/moves/web"],
      },
      archive: {
        summary: "Move the manifest's rows from live into the archive tables, in one transaction",
        usage: ["project-move archive --manifest <dir>/manifest.json"],
        flags: [{ flag: "--manifest <file>", description: "The manifest.json the export wrote" }],
        examples: ["project-move archive --manifest ~/moves/web/manifest.json"],
        notes: [
          "Refuses, deleting nothing, when the export would now be refused (a team that gained a project,",
          "a project that gained a secret), or when a team that moved holds none of the moved projects now.",
          "A row added or changed since the export stays live and is reported, and the command exits 1,",
          "and so does every moved row it points at: a new link to an item that stays, a new message",
          "of the team.",
        ],
      },
    },
    notes: [
      "Order: project edit <p> --status moving, export; import, verify there; verify, archive here.",
      "Every step prints its report and writes it to report-<step>.txt in the export directory.",
      "Moves the projects' items and their details, refs, tags, links and events, their build rows, agents,",
      "leases, tournaments, review comments, main notices and deploys, and their team when every project",
      "of the team moves (a team split across the move is refused).",
      "Project secrets never move: set them fresh on the new server with ob env set.",
      "Stays here: events with no item, and the host and personal tables (config, secrets, people,",
      "email, calendar, Slack and WhatsApp messages, standups, alert acks, job runs, GitHub deliveries).",
      "While a project is moving the API answers 409 project_moving to writes of its items, build rows,",
      "agents, leases, team, links, today ranks, journal entries, docs, roadmap members, deploys,",
      "tournaments, overnight runs and decisions, the decision ending good night and its team's scheduled",
      "jobs, and to a GitHub sync; role tick keeps the team's jobs due until the move ends.",
      "Left open, so archive reports what they add as left live: focus, the GitHub webhook, CI notify,",
      "review misses and deploys run. Local ob commands on the server write the database directly",
      "and skip this check: do not run them against a moving project.",
      "Runs on the server that holds the database, never over the API.",
    ],
  },

  usage: {
    section: "Reviews & Models",
    summary: "Day reads Claude transcripts. Report previews synthetic stdin offline",
    usage: ["usage day [--since <iso>] [--until <iso>] [--compare] [--limit <n>]", "usage report --synthetic [--json] < sample.json"],
    subcommands: {
      report: {
        summary: "Preview synthetic stdin offline. Day reads local transcripts.",
        usage: ["usage report --synthetic [--json] < sample.json"],
        flags: [{ flag: "--synthetic", description: "Declare synthetic input. Never use private or live data." }],
        notes: [
          "Provenance cannot be verified. Pipe one UTF-8 JSON object (256 KiB, depth 16).",
          "Supply observedAtMs, observations, attributionFacts and rates (256 rows each).",
          "Use 1–128 ASCII letters, digits or ./_:@+- per identifier.",
          "Models, machines, tickets, PR heads, stages and sources can appear in output.",
          "Diagnostics cover all input. Periods exclude the cutoff and lifetime covers only supplied history.",
        ],
      },
      day: {
        summary: "Summarize token usage by model, class, project, and session",
        usage: ["usage day [--since <iso>] [--until <iso>] [--compare] [--limit <n>]"],
        flags: [
          { flag: "--since <iso>", description: "Window start timestamp (default last 24h)" },
          { flag: "--until <iso>", description: "Window end timestamp (default now)" },
          { flag: "--compare", description: "Compare against the immediately preceding equal window" },
          { flag: "--limit <n>", description: "Top projects/sessions to display (default 10)" },
        ],
        examples: ["usage day", "usage day --compare --limit 5"],
      },
    },
    examples: ["usage day --compare"],
    notes: [
      "Day (default) reads local transcripts (~/.claude/projects) and the active profile's T3 weekly cache.",
      "Report reads stdin. --synthetic cannot verify provenance. Never use private or live data.",
    ],
  },

  vision: {
    section: "Reviews & Models",
    summary: "Run local mlx-vlm layout and chrome-tone screenshot comparisons",
    usage: [
      "vision compare <left> <right> [--as design|old|flag] [--design <path>] [--no-enforce]",
      "vision compare --as old|design --on <before> <after> --off <before> <after> [--design <p>]",
    ],
    subcommands: {
      compare: {
        summary: "Compare UI screenshots locally for layout and chrome-tone diffs",
        usage: [
          "vision compare <left> <right> [--as design|old|flag] [--design <path>] [--no-enforce]",
          "vision compare --as old|design --on <b1> <a1> --off <b0> <a0> [--design <path>]",
        ],
        flags: [
          { flag: "--as <mode>", description: "Comparison mode: design, old, or flag" },
          { flag: "--design <path>", description: "Design mockup image to match against" },
          { flag: "--on <b a>", description: "Before/after image pair with feature flag on" },
          { flag: "--off <b a>", description: "Before/after image pair with feature flag off" },
          { flag: "--no-enforce", description: "Print diffs and exit 0 after a successful model run" },
        ],
        examples: ["vision compare before.png after.png --as design"],
      },
    },
    examples: ["vision compare mockup.png actual.png --as design"],
    notes: ["Runs locally via mlx-vlm; images never leave this machine."],
  },

  // --- Deploy & Ops ---
  deploy: {
    section: "Deploy & Ops",
    summary: "Show deploy status, record deploys and smoke runs, trigger live deploys",
    usage: ["deploy status", "deploy run [--sha <sha>] [--ssh]", "deploy record [flags]", "deploy smoke record [flags]"],
    subcommands: {
      status: {
        summary: "Show deploys. Only a pass at or after the latest attempt verifies the SHA",
        usage: ["deploy status"],
        examples: ["deploy status", "deploy status --json"],
      },
      run: {
        summary: "Start a fire-and-forget deploy of omnislash on the API host via the API (or --ssh fallback)",
        usage: ["deploy run [--sha <sha>] [--ssh]"],
        flags: [
          { flag: "--sha <sha>", description: "Pin deploy to an exact commit SHA (7+ chars)" },
          { flag: "--ssh", description: "Last-resort SSH kick when the API is down; needs OMNISLASH_DEPLOY_SSH_HOST" },
        ],
        examples: ["deploy run --sha 82ecccc"],
      },
      record: {
        summary: "Record a deploy attempt outcome for a target (called by deploy scripts)",
        usage: ["deploy record --target <t> --host <h> --unit <u> --sha <s> --result <r> [--at <iso>]"],
        flags: [
          { flag: "--target <name>", description: "Deploy target name (required)" },
          { flag: "--host <host>", description: "Target host (required)" },
          { flag: "--unit <unit>", description: "Service unit name (required)" },
          { flag: "--sha <sha>", description: "Deployed git SHA (required)" },
          { flag: "--result <res>", description: "ok, rolled-back, or refused (required)" },
          { flag: "--at <iso>", description: "Explicit ISO timestamp" },
        ],
        examples: ["deploy record --target omnislash --host srv --unit omnislash-api.service --sha 82ecccc --result ok"],
      },
      smoke: {
        summary: "Record the smoke result of one deployed revision",
        usage: ["deploy smoke record --target <t> --sha <s> --result <r> [--step <s>] [--report-file <f>] [--at <iso>]"],
        flags: [
          { flag: "--target <name>", description: "Deploy target name (required)" },
          { flag: "--sha <sha>", description: "The revision the smoke run checked (required)" },
          { flag: "--result <res>", description: "pass, fail, error, or skipped (required)" },
          { flag: "--step <name>", description: "The step that failed, or why it was skipped (required for skipped)" },
          { flag: "--report-file <path>", description: "The smoke runner's JSON report; at most 16 KB" },
          { flag: "--at <iso>", description: "Explicit ISO timestamp; an older one than the stored row changes nothing" },
        ],
        examples: ["deploy smoke record --target omnislash --sha 82ecccc --result skipped --step no-chrome"],
      },
    },
    examples: ["deploy status", "deploy run --sha 82ecccc"],
  },

  web: {
    section: "Deploy & Ops",
    summary: "Build and serve the OB dashboard (or another app) with optional TLS",
    usage: ["web [--bind <addr>] [--port <n>] [--prebuilt] [--app <name>] [--tls-cert <p> --tls-key <p>]"],
    flags: [
      { flag: "--bind <addr>", description: "Bind address (default 127.0.0.1; OMNISLASH_WEB_BIND)" },
      { flag: "--port <n>", description: "HTTP/HTTPS listener port (default 5050)" },
      { flag: "--prebuilt", description: "Serve existing dist/ without running a build" },
      { flag: "--app <name>", description: "Serve apps/<name> instead of apps/ob-dashboard" },
      { flag: "--tls-cert <pem>", description: "TLS PEM certificate chain (requires --tls-key)" },
      { flag: "--tls-key <pem>", description: "TLS PEM private key (requires --tls-cert)" },
    ],
    examples: ["web", "web --prebuilt --bind 10.0.0.2"],
    notes: ["Refuses to start if TLS is configured with a missing or mismatched cert/key."],
  },

  cert: {
    section: "Deploy & Ops",
    summary: "Inspect or renew the LAN TLS certificate via DNS-01",
    usage: ["cert status", "cert renew [--force] [--staging] [--wait]"],
    subcommands: {
      status: {
        summary: "Check served and installed TLS cert expiry, permissions, and key match",
        usage: ["cert status"],
        examples: ["cert status --json"],
      },
      renew: {
        summary: "Issue or renew the TLS certificate via lego DNS-01",
        usage: ["cert renew [--force] [--staging] [--wait]"],
        flags: [
          { flag: "--force", description: "Renew even when not near expiry" },
          { flag: "--staging", description: "Use Let's Encrypt staging CA for rehearsals" },
          { flag: "--wait", description: "Wait for the API host job to finish" },
        ],
        examples: ["cert renew --staging --wait"],
      },
    },
    examples: ["cert status", "cert renew --wait"],
  },

  daemon: {
    section: "Deploy & Ops",
    summary: "Install, uninstall, or check the client role-tick and settle-sweep jobs",
    usage: ["daemon install | uninstall | status"],
    subcommands: {
      install: {
        summary: "Install the role-tick (15 min) and settle-sweep (30 min) client timers",
        usage: ["daemon install"],
        examples: ["daemon install"],
      },
      uninstall: {
        summary: "Remove the installed client timer",
        usage: ["daemon uninstall"],
        examples: ["daemon uninstall"],
      },
      status: {
        summary: "Show installed client scheduler status",
        usage: ["daemon status"],
        examples: ["daemon status"],
      },
    },
    examples: ["daemon status", "daemon install"],
  },

  db: {
    section: "Deploy & Ops",
    summary: "Postgres migration checks, snapshots, backups and test copies",
    usage: [
      "db inspect <NNNN> [--json]",
      "db snapshot [flags]",
      "db fetch <snapshot> [--out <dir>] [--force]",
      "db backup [--dry-run]",
      "db clone [--target <db>] [--grant-role <role> | --no-grant] [--dry-run]",
    ],
    subcommands: {
      inspect: {
        summary: "Check a Postgres migration hash and its tables and indexes over SSH",
        usage: ["db inspect <NNNN> [--json]"],
        notes: [
          "Set host (SSH alias), urlFile (absolute remote path) and database in db-inspect.json.",
          "Use $XDG_CONFIG_HOME/ob/db-inspect.json or, when unset, ~/.config/ob/db-inspect.json.",
          "Requires Bun on the host. Checks current object presence in a read-only transaction.",
        ],
        examples: ["db inspect 0030"],
      },
      clone: {
        summary: "Refresh a personal test copy of live Postgres from a fresh dump, grants included",
        usage: ["db clone [--target <db>] [--grant-role <role> | --no-grant] [--dry-run]"],
        flags: [
          { flag: "--target <db>", description: "Database to refresh (default: the profile's target)" },
          { flag: "--grant-role <role>", description: "Login role given read and write on the copy (default: the profile's grantRole)" },
          { flag: "--no-grant", description: "Grant no role on the copy" },
          { flag: "--dry-run", description: "Print the commands it would run; run nothing" },
        ],
        notes: [
          "Runs here, never via the ob API: pct on the Proxmox host, else the profile's ssh words.",
          "Profile: OB_DB_CLONE_FILE, else ~/.config/ob/db-clone.json (keys in the cli README).",
          "Installs the script when missing or stale, then runs it with OBPG_DB, OBPG_DEV_DB, OBPG_GRANT_ROLE.",
          "Refuses the live database, any protected name, postgres, template*, and the clone's own scratch names.",
        ],
        examples: ["db clone", "db clone --dry-run", "db clone --target scratch_copy --no-grant"],
      },
      snapshot: {
        summary: "Create or list rotated local pg_dump snapshots",
        usage: ["db snapshot [--dir <path>] [--keep-hourly <n>] [--keep-daily <n>] [--max-bytes <n>] [--list]"],
        flags: [
          { flag: "--dir <path>", description: "Snapshot output directory (refused over API)" },
          { flag: "--keep-hourly <n>", description: "Hourly snapshots to retain (default 24)" },
          { flag: "--keep-daily <n>", description: "Daily snapshots to retain (default 14)" },
          { flag: "--max-bytes <n>", description: "Total retention size cap in bytes (default 12 GiB)" },
          { flag: "--list", description: "List retained snapshots" },
          { flag: "--dry-run", description: "Preview without writing a dump" },
          { flag: "--wait", description: "Wait for the API host job to finish" },
        ],
        examples: ["db snapshot --list", "db snapshot --wait"],
      },
      fetch: {
        summary: "Download a snapshot from the API host to this machine (mode 0600)",
        usage: ["db fetch <snapshot> [--out <dir>] [--force]"],
        flags: [
          { flag: "--out <dir>", description: "Destination directory (default $TMPDIR/ob-db-snapshots)" },
          { flag: "--force", description: "Overwrite an existing local file" },
        ],
        examples: ["db fetch omnislash-2026-11-21.dump"],
      },
      backup: {
        summary: "Run off-machine backup to a private GitHub release (alias for backup)",
        usage: ["db backup [--dry-run] [--wait]"],
        flags: [
          { flag: "--dry-run", description: "Print planned command without running pg_dump" },
          { flag: "--wait", description: "Wait for the API host job to finish" },
        ],
        examples: ["db backup --dry-run"],
      },
    },
    examples: ["db snapshot --list", "db backup --dry-run", "db clone"],
  },

  backup: {
    section: "Deploy & Ops",
    summary: "Run off-machine Postgres backup to a private GitHub release",
    usage: ["backup [--dry-run] [--wait]"],
    flags: [
      { flag: "--dry-run", description: "Print the pg_dump command without writing a backup" },
      { flag: "--wait", description: "Wait for the API host job when run as an API client" },
    ],
    examples: ["backup --dry-run", "backup --wait"],
    notes: ["Verifies pg_dump with pg_restore --list and prunes releases older than 12 months."],
  },

  jobs: {
    section: "Deploy & Ops",
    summary: "Show scheduled job health and API host background jobs",
    usage: [
      "jobs",
      "jobs host [<id> | fetch <id> [--out <dir>]]",
      "jobs record <job> --started | --ok | --failed [--error <text>]",
    ],
    subcommands: {
      host: {
        summary: "List, inspect, or fetch files from API host jobs (db/backup/cert/sync)",
        usage: ["jobs host", "jobs host <id>", "jobs host fetch <id> [--out <dir>]"],
        examples: ["jobs host", "jobs host hj-20261105101500-a1b2c3", "jobs host fetch hj-20261105101500-a1b2c3 --out ."],
        notes: ["fetch unpacks a succeeded job's files into --out, or into ./<id> unless it already holds files."],
      },
      record: {
        summary: "Record a run of a declared job that a host process other than ob made",
        usage: ["jobs record <job> --started", "jobs record <job> --ok", "jobs record <job> --failed [--error <text>]"],
        flags: [
          { flag: "--started", description: "The run started" },
          { flag: "--ok", description: "The run succeeded" },
          { flag: "--failed", description: "The run failed" },
          { flag: "--error <text>", description: "With --failed: what failed" },
        ],
        examples: ["jobs record cert-renew --started", "jobs record cert-renew --failed --error exit-code/1"],
        notes: ["Runs on the API host against its store; an API client refuses it."],
      },
    },
    examples: ["jobs", "jobs host"],
    notes: [
      "Below the daemon table: each `ob schedule` job, its last status, last and next run.",
      "A job that failed 2+ runs in a row says so. --json stays the daemon jobs.",
    ],
  },

  schedule: {
    section: "Deploy & Ops",
    summary: "Create, list, inspect, pause, resume, run, and delete scheduled jobs",
    usage: [
      "schedule add <name> (--once|--every|--cron) (--team --role --prompt | --cmd)",
      "schedule list [--all]",
      "schedule show <name|id> [--runs <n>]",
      "schedule pause|resume|run|delete <name|id>",
    ],
    subcommands: {
      add: {
        summary: "Create a scheduled role-prompt or shell-command job",
        usage: [
          "schedule add <name> --once|--every|--cron <v> --team <t> --role <r> --prompt <p>",
          "schedule add <name> --every|--cron <v> --team <t> --role <r> --prompt <p> --while-building",
          "schedule add <name> --once|--every|--cron <v> --cmd <shell> [--cwd <p>] [--host <h>]",
        ],
        flags: [
          { flag: "--once <iso>", description: "Run once at an ISO-8601 UTC timestamp; a time already past is refused" },
          { flag: "--every <dur>", description: "Repeat on an interval (e.g. 90s, 15m, 1h, 6h, 1d; min 60s)" },
          { flag: "--cron <expr>", description: "Repeat on a 5-field UTC cron expression" },
          { flag: "--team <name>", description: "Target team for a role job" },
          { flag: "--role <role>", description: "Target role: architect, sentinel, or muse" },
          { flag: "--prompt <text>", description: "Prompt delivered to the target role" },
          { flag: "--cmd <shell>", description: "Shell command for a command job" },
          { flag: "--cwd <path>", description: "Working directory for a command job" },
          { flag: "--host <name>", description: "Client hostname filter for a command job" },
          { flag: "--ignore-good-night", description: "Run even while the good-night lock is active" },
          { flag: "--while-building", description: "Role job: fire only while its team has a build not waiting on the owner" },
        ],
        examples: [
          'schedule add sweep --cron "0 3 * * *" --team core --role architect --prompt "Sweep"',
          'schedule add watchdog-core --every 1h --team core --role architect --prompt "Check" --while-building',
          'schedule add health-ping --every 15m --cmd "echo ok" --host desk',
        ],
      },
      list: {
        summary: "List enabled scheduled jobs (or all jobs with --all)",
        usage: ["schedule list [--all]"],
        flags: [{ flag: "--all", description: "Include paused scheduled jobs" }],
        examples: ["schedule list", "schedule list --all --json"],
      },
      show: {
        summary: "Show a scheduled job and its recent runs",
        usage: ["schedule show <name|id> [--runs <n>]"],
        flags: [{ flag: "--runs <n>", description: "Number of recent runs to include (1-500, default 10)" }],
        examples: ["schedule show nightly-sweep", "schedule show 1 --runs 20 --json"],
      },
      pause: {
        summary: "Pause a scheduled job without deleting it",
        usage: ["schedule pause <name|id>"],
        examples: ["schedule pause nightly-sweep"],
      },
      resume: {
        summary: "Resume a paused scheduled job and recompute its next run",
        usage: ["schedule resume <name|id>"],
        examples: ["schedule resume nightly-sweep"],
      },
      run: {
        summary: "Mark an enabled job due now (sets next_run_at to now)",
        usage: ["schedule run <name|id>"],
        examples: ["schedule run nightly-sweep"],
      },
      delete: {
        summary: "Delete a scheduled job and its recorded runs",
        usage: ["schedule delete <name|id>"],
        examples: ["schedule delete nightly-sweep"],
      },
    },
    examples: [
      'schedule add sweep --cron "0 3 * * *" --team core --role architect --prompt "Check PRs"',
      "schedule list --all",
      "schedule show sweep",
    ],
    notes: [
      "Pass one of --once, --every, or --cron and one target (--team/--role/--prompt or --cmd).",
      "Admin-only over the API (/schedules): scoped API tokens are refused with 403.",
      "`ob role tick` (every 15 min) runs due jobs; the server only claims, a command runs where it was claimed.",
      "Under good night an interval/cron job is skipped to its next time; a --once job waits for the lock to end.",
      "A --while-building job is skipped while no build is in flight, one waiting on the owner aside (`run` too).",
      "The names tick and runs are reserved.",
    ],
  },

  alerts: {
    section: "Deploy & Ops",
    summary: "List proactive alerts, print morning digest, or snooze an alert",
    usage: ["alerts [--digest [--notify]]", "alerts snooze <key>"],
    subcommands: {
      snooze: {
        summary: "Snooze an alert by its key",
        usage: ["alerts snooze <key>"],
        examples: ["alerts snooze job:gmail-sync"],
      },
    },
    flags: [
      { flag: "--digest", description: "Print the single-message morning summary" },
      { flag: "--notify", description: "Push action alerts or digest through Home Assistant" },
    ],
    examples: ["alerts", "alerts --digest --notify", "alerts snooze stale:APP-12"],
  },

  cloudflare: {
    section: "Deploy & Ops",
    summary: "Inspect Cloudflare zones, tunnel versions, and manage DNS records",
    usage: ["cloudflare zones", "cloudflare tunnels [--floor <ver>]", "cloudflare dns <list|add|rm> ..."],
    subcommands: {
      zones: {
        summary: "List Cloudflare zones accessible to the stored token",
        usage: ["cloudflare zones"],
        examples: ["cloudflare zones"],
      },
      tunnels: {
        summary: "Check cloudflared connector versions across tunnels (exit 1 if stale)",
        usage: ["cloudflare tunnels [--floor <version>]"],
        flags: [{ flag: "--floor <ver>", description: "Minimum acceptable cloudflared version (e.g. 2026.10.2)" }],
        examples: ["cloudflare tunnels --floor 2026.10.2"],
      },
      dns: {
        summary: "List, add, or remove DNS records in a zone (writes require --yes)",
        usage: [
          "cloudflare dns list <zone>",
          "cloudflare dns add <zone> <type> <name> <content> [--proxied] [--ttl <sec>] [--yes]",
          "cloudflare dns rm <zone> <record-id|name> [--yes]",
        ],
        flags: [
          { flag: "--proxied", description: "Enable Cloudflare proxy (A, AAAA, CNAME only)" },
          { flag: "--ttl <sec>", description: "TTL in seconds (1 for auto, or 60..86400)" },
          { flag: "-y, --yes", description: "Apply the DNS write (without --yes, performs a dry run)" },
        ],
        examples: ["cloudflare dns list example.com", "cloudflare dns add example.com A app 1.2.3.4 --yes"],
      },
    },
    examples: ["cloudflare zones", "cloudflare tunnels", "cloudflare dns list example.com"],
  },

  // --- Integrations ---
  sync: {
    section: "Integrations",
    summary: "Ingest GitHub PR events into the event store",
    usage: ["sync [--source github] [--since <when>] [--backfill]"],
    flags: [
      { flag: "--source <src>", description: "Event source to sync (github)" },
      { flag: "--since <when>", description: "Start window date or duration" },
      { flag: "--backfill", description: "Backfill historical PR data" },
    ],
    examples: ["sync --source github", "sync --source github --since 7d"],
    notes: ["Served over the API: runs on the API host using the stored GitHub token."],
  },

  ci: {
    section: "Integrations",
    summary: "Check latest GitHub Actions push runs on main across projects",
    usage: ["ci main [--project <slug>] [--notify]"],
    subcommands: {
      main: {
        summary: "Show latest completed push run on main per project workflow",
        usage: ["ci main [--project <slug>] [--notify]"],
        flags: [
          { flag: "--project <slug>", description: "Check a single project" },
          { flag: "--notify", description: "Store a note in the team's sentinel inbox on a red run and its recovery" },
        ],
        examples: ["ci main", "ci main --project app --notify"],
      },
    },
    examples: ["ci main"],
  },

  github: {
    section: "Integrations",
    summary: "Audit or configure GitHub webhooks for tracked projects",
    usage: ["github hooks [--yes]"],
    subcommands: {
      hooks: {
        summary: "Check or repair project webhooks pointing at the ob webhook receiver",
        usage: ["github hooks [--yes]"],
        flags: [{ flag: "-y, --yes", description: "Create or update webhooks (dry run without --yes)" }],
        examples: ["github hooks", "github hooks --yes"],
      },
    },
    examples: ["github hooks"],
  },

  person: {
    section: "Integrations",
    summary: "Manage people directory records and communication handles",
    usage: ["person <add|set|list|show|rm> [args]"],
    subcommands: {
      add: {
        summary: "Add a person record",
        usage: ['person add "<real name>" [--role <r>] [--github <h>] [--email <e>] [flags]'],
        flags: [
          { flag: "--role <role>", description: "Role or title" },
          { flag: "--github <handle>", description: "GitHub username" },
          { flag: "--linear <id>", description: "Linear user id" },
          { flag: "--linear-name <n>", description: "Linear display name" },
          { flag: "--slack <id>", description: "Slack user id" },
          { flag: "--slack-handle <h>", description: "Slack handle" },
          { flag: "--whatsapp-jid <j>", description: "WhatsApp JID" },
          { flag: "--email <addr>", description: "Email address" },
          { flag: "--notes <text>", description: "General notes" },
          { flag: "--relationship <r>", description: "Relationship label" },
          { flag: "--comms-style <s>", description: "Communication style" },
          { flag: "--comms-notes <t>", description: "Communication notes" },
          { flag: "--id-number <id>", description: "SA identity number (masked on all outputs)" },
        ],
        examples: ['person add "Jane Doe" --github janedoe --email jane@example.com'],
      },
      set: {
        summary: "Update fields on an existing person record",
        usage: ["person set <id> [--role <r>] [--github <h>] [--email <e>] [same flags as add]"],
        flags: [
          { flag: "--role <role>", description: "Role or title" },
          { flag: "--github <handle>", description: "GitHub username" },
          { flag: "--email <addr>", description: "Email address" },
          { flag: "--whatsapp-jid <j>", description: "WhatsApp JID" },
          { flag: "--notes <text>", description: "General notes" },
          { flag: "--id-number <id>", description: "SA identity number (masked on all outputs)" },
        ],
        examples: ["person set 3 --github janedoe"],
      },
      list: {
        summary: "List all people in the directory",
        usage: ["person list"],
        examples: ["person list"],
      },
      show: {
        summary: "Show one person by id, handle, or name",
        usage: ["person show <id|handle|name> [--reveal]"],
        flags: [{ flag: "--reveal", description: "Print unmasked --id-number (hidden by default)" }],
        examples: ["person show janedoe"],
      },
      rm: {
        summary: "Remove a person record",
        usage: ["person rm <id>"],
        examples: ["person rm 3"],
      },
    },
    examples: ["person list", "person show janedoe"],
    notes: ["Served over the API. Identity numbers are masked unless 'person show --reveal' is used."],
  },

  whois: {
    section: "Integrations",
    summary: "Resolve a GitHub, Linear, Slack handle, or email to a person",
    usage: ["whois <handle>"],
    examples: ["whois janedoe", "whois jane@example.com"],
  },

  // --- System ---
  config: {
    section: "System",
    summary: "Read or update tracker configuration key/value pairs",
    usage: ["config", "config get <key>", "config set <key> <value>"],
    subcommands: {
      get: {
        summary: "Print a single configuration value",
        usage: ["config get <key>"],
        examples: ["config get spinoff_engine"],
      },
      set: {
        summary: "Set a configuration value",
        usage: ["config set <key> <value>"],
        examples: ["config set spinoff_engine claude", `config set demo_env_by_repo '{"acme":{"ports":["PORT"]}}'`],
      },
    },
    examples: ["config", "config get spinoff_engine", "config set wayfinder_repo org/repo"],
    notes: ["Over the API, reads/writes the server config table (remote_host is refused)."],
  },

  cursor: {
    section: "System",
    summary: "Get or set per-skill opaque cursor values",
    usage: ["cursor get <skill> <key>", "cursor set <skill> <key> <value>"],
    subcommands: {
      get: {
        summary: "Read a stored skill cursor value",
        usage: ["cursor get <skill> <key>"],
        examples: ["cursor get sync last_id"],
      },
      set: {
        summary: "Write a stored skill cursor value",
        usage: ["cursor set <skill> <key> <value>"],
        examples: ["cursor set sync last_id 42"],
      },
    },
    examples: ["cursor get sync last_id"],
  },

  secret: {
    section: "System",
    summary: "Store, retrieve, list, and delete AES-256-GCM encrypted secrets",
    usage: ["secret <set|get|list|rm|import> [name]"],
    subcommands: {
      set: {
        summary: "Encrypt and store a secret value read from stdin",
        usage: ["secret set <name>"],
        examples: ['printf "%s" "$TOKEN" | ob secret set github'],
      },
      get: {
        summary: "Decrypt and print a stored secret value",
        usage: ["secret get <name>"],
        examples: ["secret get github"],
      },
      list: {
        summary: "List secret names and ages (never prints values)",
        usage: ["secret list"],
        examples: ["secret list"],
      },
      rm: {
        summary: "Delete a stored secret",
        usage: ["secret rm <name>"],
        examples: ["secret rm old-token"],
      },
      import: {
        summary: "Import legacy local token files into the encrypted store (local only)",
        usage: ["secret import"],
        examples: ["secret import"],
      },
    },
    examples: ["secret list", "secret get github"],
    notes: ["Over the API, set/get/list/rm travel over HTTPS while decryption stays on the host."],
  },

  env: {
    section: "System",
    summary: "A shared project's secrets, and running a command with them",
    usage: ["env <list|get|set|rotate|rm> [name] --project <p>", "env run --project <p> -- <cmd> [args...]"],
    subcommands: {
      list: {
        summary: "List a project's secret names, versions and who wrote them (never prints values)",
        usage: ["env list --project <p>"],
        examples: ["env list --project alpha"],
      },
      get: {
        summary: "Print a project secret's value",
        usage: ["env get <name> --project <p> [--version <n>]"],
        flags: [{ flag: "--version <n>", description: "A version retired less than 24 hours ago" }],
        examples: ["env get STRIPE_KEY --project alpha"],
      },
      set: {
        summary: "Store a new project secret as version 1, value read from stdin",
        usage: ["env set <name> --project <p>"],
        examples: ['printf "%s" "$KEY" | ob env set STRIPE_KEY --project alpha'],
      },
      rotate: {
        summary: "Write the next version of a project secret, value read from stdin",
        usage: ["env rotate <name> --project <p>"],
        examples: ['printf "%s" "$KEY" | ob env rotate STRIPE_KEY --project alpha'],
      },
      rm: {
        summary: "Delete every version of a project secret",
        usage: ["env rm <name> --project <p>"],
        examples: ["env rm STRIPE_KEY --project alpha"],
      },
      run: {
        summary: "Run a command with the project's secrets in its environment",
        usage: ["env run --project <p> -- <cmd> [args...]"],
        examples: ["env run --project alpha -- bun run deploy"],
        notes: [
          "Writes no file. Each secret is one audited read. Exits with the command's exit code.",
          "Refuses secrets named PATH, HOME, NODE_OPTIONS, LD_*, DYLD_*, BASH_FUNC_*, OB_* and the like.",
        ],
      },
    },
    flags: [{ flag: "--project <p>", description: "The project whose secrets to use (required)" }],
    examples: ["env list --project alpha", "env run --project alpha -- bun run deploy"],
    notes: [
      "Reaches the project's secrets through your token's grant; outside it the project is not found.",
      "A secret's name is an environment variable name ([A-Za-z_][A-Za-z0-9_]*).",
      "Every read, set, rotate and rm is audited on the server. 'ob help environment' lists ob's own variables.",
    ],
  },

  creds: {
    section: "System",
    summary: "List credential inventory and verify live credential health",
    usage: ["creds", "creds check (<name> | --all)"],
    subcommands: {
      check: {
        summary: "Verify one credential or all credentials against their providers",
        usage: ["creds check <name>", "creds check --all"],
        flags: [{ flag: "--all", description: "Check every credential in the inventory" }],
        examples: ["creds check github", "creds check --all"],
        notes: ["Exits 1 if any checked credential is FAILED and records the verdict."],
      },
    },
    examples: ["creds", "creds check --all"],
  },

  gate: {
    section: "System",
    summary: "Run the repo's gate.json, cached by commit and file hash (CI runs it)",
    usage: ["gate run [--force] [--json]"],
    subcommands: {
      run: {
        summary: "Run gate.json's steps in order; stop at the first that fails",
        usage: ["gate run", "gate run --force"],
        flags: [
          { flag: "--force", description: "Run even when this sha and gate.json hash have a stored result, and store the new one" },
          { flag: "--json", description: "Print the result: sha, file_hash, ok, failed, steps (exit, wall time, log), log_dir, cached" },
        ],
        examples: ["gate run", "gate run --force"],
      },
    },
    notes: [
      'gate.json at the repo root: {"steps": [{"name", "run", "env"?}]}; each run is a bash command.',
      "Results are stored in <git common dir>/ob-gate/ by HEAD sha and gate.json hash, red ones too.",
      "OB_GATE_AFFECTED selects a separate cache per MOON_BASE (default origin/main).",
      "A second run at the same pair prints the stored result and runs nothing.",
      "A dirty worktree is run and never stored. Exit 1 on red. Needs no tracker.",
      "Each step's whole output is kept in ob-gate/logs/<run>/; a red line ends with the failed step's log.",
      "The newest 20 runs and every run under 24 hours old are kept.",
    ],
    examples: ["gate run"],
  },

  skills: {
    section: "System",
    summary: "Check Claude, Codex and Antigravity skills",
    usage: ["skills doctor [--fix] [--json]"],
    subcommands: {
      doctor: {
        summary: "Check Claude links, Codex and Antigravity links and the Antigravity entry",
        usage: ["skills doctor", "skills doctor --fix"],
        flags: [{ flag: "--fix", description: "Update older Claude links, install missing skills and retire stale checkout links" }],
        examples: ["skills doctor", "skills doctor --fix"],
      },
    },
    notes: [
      "Checkouts: the repo_checkouts setting, else ~/dev/<team>/<name>, else ~/dev/<name>. Honours HOME.",
      "Leaves personal-only links and links marked (personal newer) unchanged.",
      "--fix installs each folder with a SKILL.md for Claude, Codex and Antigravity.",
      "It prunes stale links to this checkout and removes the old nested Codex link after migration.",
      "--fix skips Codex if its home or role policies are missing and preserves conflicting paths.",
      "Antigravity (agy) reads ~/.gemini/config/skills.json; --fix adds an entry for omnislash's skills folder.",
      "--fix keeps the other keys and entries of skills.json.",
      "An unreadable skills.json, no ~/.gemini or no omnislash skills folder is reported and left as is.",
      "Nothing else is written.",
    ],
    examples: ["skills doctor"],
  },

  "test-user": {
    section: "System",
    summary: "Manage test-account registry entries and encrypted credentials",
    usage: ["test-user <add|list|show|check> [args]"],
    subcommands: {
      add: {
        summary: "Register a test user (reads secret value from stdin)",
        usage: ["test-user add <label> [--role <r>] [--email <e>] [--workspace <w>] [--env <e>]"],
        flags: [
          { flag: "--role <role>", description: "Test account role" },
          { flag: "--email <addr>", description: "Test account email" },
          { flag: "--workspace <w>", description: "Workspace name" },
          { flag: "--env <env>", description: "Target environment" },
          { flag: "--secret-ref <r>", description: "Secret store key override" },
          { flag: "--notes <text>", description: "Additional notes" },
        ],
        examples: ['printf "pass" | ob test-user add smoke-admin --role admin --env staging'],
      },
      list: {
        summary: "List registered test users",
        usage: ["test-user list"],
        examples: ["test-user list"],
      },
      show: {
        summary: "Show metadata for a test user",
        usage: ["test-user show <label>"],
        examples: ["test-user show smoke-admin"],
      },
      check: {
        summary: "Verify a test user's stored secret is present",
        usage: ["test-user check <label>"],
        examples: ["test-user check smoke-admin"],
      },
    },
    examples: ["test-user list", "test-user check smoke-admin"],
  },
};

function formatAlignedRows(rows: readonly (readonly [string, string])[], minColWidth = 14): string[] {
  const maxKey = rows.reduce((acc, [key]) => Math.max(acc, key.length), minColWidth);
  const colWidth = maxKey + 2;
  return rows.map(([key, desc]) => `  ${key.padEnd(colWidth)}${desc}`);
}

export function renderRootHelp(): string {
  const lines: string[] = [
    "Jasper — OmniSlash personal task tracker",
    "Usage: jasper <command> [args] [flags]",
    "Usage: ob <command> [args] [flags]",
  ];

  const entries = Object.entries(COMMAND_HELP);
  const maxCmdLen = entries.reduce((acc, [name]) => Math.max(acc, name.length), 12);

  for (const section of HELP_SECTIONS) {
    const group = entries.filter(([, meta]) => meta.section === section);
    if (group.length === 0) continue;
    lines.push("", `${section}:`);
    for (const [name, meta] of group) {
      lines.push(`  ${name.padEnd(maxCmdLen + 2)}${meta.summary}`);
    }
  }

  lines.push(
    "",
    "Global flags:",
    ...formatAlignedRows(
      GLOBAL_FLAGS.map((f) => [f.flag, f.description] as const),
      14,
    ),
    "",
    "More:",
    "  ob <command> --help               Show command usage, flags, subcommands, and examples",
    "  ob help <command> [subcommand]    Show help for a command or subcommand",
    "  ob help environment               Show OMNISLASH_* and OB_* environment variables",
    "  Exit codes: 0 ok/help, 1 runtime error, 2 usage error",
  );

  return lines.join("\n");
}

/**
 * OS-290: the command plugin groups, printed after the core root help when plugins are loaded. A separate
 * step so `HelpSection` stays the closed core union and `renderRootHelp()` stays the static core text.
 * Empty when no plugin added a command.
 */
export function renderPluginHelp(groups: readonly { name: string; commands: readonly { name: string; summary: string }[] }[]): string {
  const width = groups.flatMap((g) => g.commands).reduce((acc, c) => Math.max(acc, c.name.length), 12);
  const lines: string[] = [];
  for (const group of groups) {
    lines.push("", `Plugin: ${group.name}`);
    for (const c of group.commands) lines.push(`  ${c.name.padEnd(width + 2)}${c.summary}`);
  }
  return lines.join("\n");
}

function formatExample(example: string): string {
  return /\bob\s/.test(example) ? example : `ob ${example}`;
}

/** A command's help page. `entry` is a command plugin's help (OS-290); without it the core entry is used. */
export function renderCommandHelp(command: string, entry?: Omit<CommandHelp, "section">): string {
  if (!entry && !Object.hasOwn(COMMAND_HELP, command)) {
    throw new Error(`unknown command '${command}'`);
  }
  const meta = entry ?? COMMAND_HELP[command]!;
  const lines: string[] = [`ob ${command} — ${meta.summary}`, "", "Usage:"];
  for (const u of meta.usage) {
    lines.push(`  ob ${u}`);
  }

  if (meta.subcommands) {
    const subEntries = Object.entries(meta.subcommands);
    lines.push(
      "",
      "Subcommands:",
      ...formatAlignedRows(
        subEntries.map(([sub, info]) => [sub, info.summary] as const),
        12,
      ),
    );
  }

  if (meta.flags && meta.flags.length > 0) {
    lines.push(
      "",
      "Flags:",
      ...formatAlignedRows(
        meta.flags.map((f) => [f.flag, f.description] as const),
        14,
      ),
    );
  }

  if (meta.examples && meta.examples.length > 0) {
    lines.push("", "Examples:");
    for (const ex of meta.examples) {
      lines.push(`  ${formatExample(ex)}`);
    }
  }

  if (meta.notes && meta.notes.length > 0) {
    lines.push("", "Notes:");
    for (const note of meta.notes) {
      lines.push(`  - ${note}`);
    }
  }

  if (meta.subcommands) {
    lines.push("", `Run 'ob ${command} <subcommand> --help' for subcommand details.`);
  }

  return lines.join("\n");
}

export function renderSubcommandHelp(command: string, subcommand: string, entry?: Omit<CommandHelp, "section">): string {
  if (!entry && !Object.hasOwn(COMMAND_HELP, command)) {
    throw new Error(`unknown command '${command}'`);
  }
  const meta = entry ?? COMMAND_HELP[command]!;
  if (!meta.subcommands || !Object.hasOwn(meta.subcommands, subcommand)) {
    throw new Error(`unknown subcommand '${subcommand}' for 'ob ${command}'`);
  }
  const sub = meta.subcommands[subcommand]!;
  const lines: string[] = [`ob ${command} ${subcommand} — ${sub.summary}`, "", "Usage:"];
  for (const u of sub.usage) {
    lines.push(`  ob ${u}`);
  }

  if (sub.flags && sub.flags.length > 0) {
    lines.push(
      "",
      "Flags:",
      ...formatAlignedRows(
        sub.flags.map((f) => [f.flag, f.description] as const),
        14,
      ),
    );
  }

  if (sub.examples && sub.examples.length > 0) {
    lines.push("", "Examples:");
    for (const ex of sub.examples) {
      lines.push(`  ${formatExample(ex)}`);
    }
  }

  if (sub.notes && sub.notes.length > 0) {
    lines.push("", "Notes:");
    for (const note of sub.notes) {
      lines.push(`  - ${note}`);
    }
  }

  return lines.join("\n");
}

export function renderEnvHelp(): string {
  const lines: string[] = [
    "ob environment variables",
    "",
    ...formatAlignedRows(
      ENV_VARS.map((v) => [v.name, v.description] as const),
      26,
    ),
    "",
    "Run 'ob --help' to list commands.",
  ];
  return lines.join("\n");
}

export function resolveHelp(args: readonly string[]): { text: string } | { error: string } {
  if (args.length === 0) {
    return { text: renderRootHelp() };
  }
  if (args.length === 1 && args[0] === "environment") {
    return { text: renderEnvHelp() };
  }

  const [cmd, sub] = args;
  if (!cmd || !Object.hasOwn(COMMAND_HELP, cmd)) {
    return { error: `unknown command '${cmd ?? ""}'. Run 'ob --help' to list commands.` };
  }

  return resolveEntryHelp(cmd, sub, COMMAND_HELP[cmd]!);
}

/** OS-290: `ob help <plugin-command> [sub]`, resolved the way a core command's help is. */
export function resolvePluginCommandHelp(
  cmd: string,
  sub: string | undefined,
  entry: Omit<CommandHelp, "section">,
): { text: string } | { error: string } {
  return resolveEntryHelp(cmd, sub, entry, entry);
}

function resolveEntryHelp(
  cmd: string,
  sub: string | undefined,
  entry: Omit<CommandHelp, "section">,
  plugin?: Omit<CommandHelp, "section">,
): { text: string } | { error: string } {
  if (sub === undefined) {
    return { text: renderCommandHelp(cmd, plugin) };
  }

  const canonicalSub =
    entry.subcommandAliases && Object.hasOwn(entry.subcommandAliases, sub)
      ? entry.subcommandAliases[sub]!
      : sub;
  if (entry.subcommands && Object.hasOwn(entry.subcommands, canonicalSub)) {
    return { text: renderSubcommandHelp(cmd, canonicalSub, plugin) };
  }

  if (!entry.subcommands || entry.acceptsPositional === true) {
    return { text: renderCommandHelp(cmd, plugin) };
  }

  return {
    error: `unknown subcommand '${sub}' for 'ob ${cmd}'. Run 'ob ${cmd} --help' to list subcommands.`,
  };
}
