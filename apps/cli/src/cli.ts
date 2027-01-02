import { cmdStaff } from "./commands/staff.ts";
import { cmdCapability } from "./commands/capability.ts";
import { parseArgs } from "node:util";
import { openDb, resolveDbPath } from "./db.ts";
import { replicaUnderPostgresMessage } from "./db/servable.ts";
import {
  commandStore,
  getStore,
  isPostgresServable,
  postgresIdleTimeoutForCommand,
  resetStore,
  sqliteStoreFor,
  unusableSqliteHandle,
  type Store,
} from "./db/store.ts";
import { resolveStoreKind } from "./db/store-kind.ts";
import { resolveApiMode } from "./api/servers.ts";
import type { HostJobWait } from "./api/host-job-client.ts";
import { runApi, runWithRefusingStore } from "./api/run.ts";
import type { ApiDownload, ApiTransport } from "./api/client.ts";
import { AppError, UsageError } from "./errors.ts";
import { modeFromFlags, printedBytes, resetPrintedBytes, warn } from "./output.ts";
import type { Ctx, Flags } from "./ctx.ts";
import {
  cmdAdd,
  cmdEdit,
  cmdLink,
  cmdNote,
  cmdRm,
  cmdTag,
  cmdUntag,
  rewriteAddProjectArgv,
} from "./commands/capture.ts";
import {
  cmdBlock,
  cmdClose,
  cmdReady,
  cmdReopen,
  cmdStart,
  cmdState,
  cmdUnblock,
} from "./commands/state.ts";
import { cmdList, cmdNext, cmdSearch, cmdShow } from "./commands/query.ts";
import { cmdBrief } from "./commands/brief.ts";
import { cmdFocus, cmdOrder, cmdToday } from "./commands/focus.ts";
import { cmdPorts } from "./ports.ts";
import { cmdConfig, cmdCursor, cmdProject } from "./commands/admin.ts";
import { cmdWiki } from "./commands/wiki.ts";
import { cmdSync } from "./commands/sync.ts";
import { cmdAlerts } from "./commands/alerts.ts";
import { cmdDaemon, cmdLease, cmdAgent, cmdAgents, cmdInflight } from "../../../platform/cli-coord/src/commands/coord.ts";
import { cmdRoadmap } from "./commands/roadmap.ts";
import { cmdDecision } from "./commands/decision.ts";
import { HUMAN_ACTOR } from "./decisions.ts";
import { cmdPlan, localPlans } from "./commands/plan.ts";
import { cmdDoc } from "./commands/doc.ts";
import { cmdLearning } from "./commands/learning.ts";
import { cmdMemory } from "./commands/memory.ts";
import { cmdTestUser } from "./commands/testuser.ts";
import { cmdReviewMiss } from "./commands/reviewmiss.ts";
import { cmdMachine } from "./commands/machine.ts";
import { cmdReview } from "./commands/review.ts";
import { cmdGate } from "./commands/gate.ts";
import { cmdPerson, cmdWhois } from "./commands/person.ts";
import { cmdTournament } from "./commands/tournament.ts";
import { cmdCi, cmdGithub } from "./commands/ci.ts";
import { cmdOvernight } from "./commands/overnight.ts";
import { cmdNight } from "./commands/night.ts";
import { cmdFlake } from "./commands/flake.ts";
import { withLaunchHost } from "./flake-hold.ts";
import { readNightLock, refuseAtNight, refuseRemoteAtNight } from "./night.ts";
import { cmdRelease } from "./commands/release.ts";
import { cmdTags } from "./commands/tags.ts";
import { cmdModels } from "./commands/models.ts";
import { cmdApiToken } from "./commands/api-token.ts";
import { cmdProjectMove } from "./commands/project-move.ts";
import { cmdUsage } from "./commands/usage.ts";
import { cmdCloudflare } from "./commands/cloudflare.ts";
import { cmdLog } from "./commands/log.ts";
import { cmdStatus } from "./commands/status.ts";
import { cmdSpinoff, refuseOverUsageBeforeDispatch, rewriteSpinoffRepoArgv, spinoffEnqueueRef, ticketProjectRepoFor } from "../../../platform/cli-coord/src/commands/spinoff.ts";
import { cmdWeb } from "./commands/web.ts";
import { cmdCert } from "./commands/cert.ts";
import { cmdStandup } from "./commands/standup.ts";
import { cmdBackup, cmdDb } from "./commands/db.ts";
import type { GoogleAuthDeps } from "../../../platform/cli-sources/src/commands/google.ts";
import { cmdSecret } from "./commands/secret.ts";
import { cmdEnv } from "./commands/env.ts";
import { cmdCreds } from "./commands/creds.ts";
import { cmdSkills, expandSkillsFixFlag } from "./commands/skills.ts";
import { cmdVision, expandVisionPairFlags } from "./commands/vision.ts";
import { cmdSchedule, expandScheduleOnceFlag } from "./commands/schedule.ts";
import { cmdT3 } from "./commands/t3.ts";
import { cmdRole } from "./commands/role.ts";
import { cmdInbox, cmdSend } from "./commands/inbox.ts";
import { cmdTriage } from "./commands/triage.ts";
import { cmdIssue } from "./commands/issue.ts";
import { cmdJobs } from "./commands/jobs.ts";
import { cmdDeploy } from "./commands/deploy.ts";
import { jobForInvocation, recordJobAttempt, recordJobResult } from "./jobs.ts";
import {
  configuredRemoteHost,
  RemoteConfigUnreadable,
  hopGuardMessage,
  isHop,
  planExecution,
  remoteWriter,
  sshExec,
  unreachableMessage,
  type RemoteExec,
} from "./remote.ts";
import {
  markReplicaDirty,
  openReplicaForRead,
  readMeta,
  refreshReplica,
  replicaPath,
  stalenessNotice,
} from "./replica.ts";
import { existsSync } from "node:fs";
import { Database } from "bun:sqlite";
import { renderPluginHelp, renderRootHelp, resolveHelp, resolvePluginCommandHelp } from "./help.ts";

export {
  COMMAND_HELP,
  ENV_VARS,
  GLOBAL_FLAGS,
  renderCommandHelp,
  renderEnvHelp,
  renderRootHelp,
  renderSubcommandHelp,
  resolveHelp,
} from "./help.ts";
import { emptyCommandPlugins, loadCommandPlugins, movedCommandHint, type CommandPluginRegistry } from "./command-plugins.ts";

/**
 * The ONE flag table `parseArgs` reads. Exported (#1301) so the flag-drift backstop can assert that
 * every flag `HELP` names is in it: the help text and this table are two places that must agree, and
 * until 1301 nothing checked that they did.
 */
export const FLAGS = {
  json: { type: "boolean" },
  quiet: { type: "boolean", short: "q" },
  table: { type: "boolean" },
  db: { type: "string" },
  local: { type: "boolean" },
  "no-daemon": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  type: { type: "string" },
  "initiative": { type: "string" },
  "release": { type: "string" },
  "due": { type: "string" },
  "step": { type: "string" },
  "covers": { type: "string" },
  "test": { type: "string" },
  "resolution": { type: "string" },
  expect: { type: "string" },
  "expect-version": { type: "string" },
  "blocking": { type: "boolean" },
  "no-blocking": { type: "boolean" },
  "in": { type: "boolean" },
  kind: { type: "string" },
  key: { type: "string" },
  project: { type: "string" },
  server: { type: "string" },
  priority: { type: "string" },
  body: { type: "string" },
  decision: { type: "string", multiple: true },
  "made-by": { type: "string" },
  tag: { type: "string", multiple: true },
  link: { type: "string" },
  url: { type: "string" },
  title: { type: "string" },
  reason: { type: "string" },
  summary: { type: "string" },
  missed: { type: "string" },
  refs: { type: "string" },
  owner: { type: "string" },
  rank: { type: "string" },

  top: { type: "boolean" },
  before: { type: "string" },
  after: { type: "string" },
  clear: { type: "boolean" },
  open: { type: "boolean" },

  decisions: { type: "boolean" },
  status: { type: "string" },
  since: { type: "string" },

  until: { type: "string" },

  urgent: { type: "string" },
  compare: { type: "boolean" },
  days: { type: "string" },
  query: { type: "string" },
  max: { type: "string" },
  "updated-after": { type: "string" },

  "stale-days": { type: "string" },
  "provider-kind": { type: "string" },
  "provider": { type: "string" },
  "state": { type: "string" },
  by: { type: "string" },
  limit: { type: "string" },
  remote: { type: "string" },
  icon: { type: "string" },
  "display-name": { type: "string" },
  stage: { type: "string" },
  machines: { type: "string" },

  team: { type: "string" },
  projects: { type: "string" },
  remove: { type: "boolean" },
  points: { type: "string" },
  backfill: { type: "boolean" },
  digest: { type: "boolean" },
  notify: { type: "boolean" },
  ttl: { type: "string" },
  timeout: { type: "string" },
  within: { type: "string" },
  wait: { type: "boolean" },
  ssh: { type: "boolean" },
  source: { type: "string" },
  "target-date": { type: "string" },
  "source-ref": { type: "string" },
  context: { type: "string" },
  choice: { type: "string" },
  rationale: { type: "string" },
  alternatives: { type: "string" },
  "decided-at": { type: "string" },
  "learn-kind": { type: "string" },
  progress: { type: "string" },
  why: { type: "string" },
  role: { type: "string" },
  email: { type: "string" },
  checked: { type: "string" },
  revision: { type: "string" },
  "item-revision": { type: "string" },
  workspace: { type: "string" },
  env: { type: "string" },
  "secret-ref": { type: "string" },
  scope: { type: "string" },
  "scope-ref": { type: "string" },
  channel: { type: "string" },
  handle: { type: "string" },
  class: { type: "string" },
  pr: { type: "string" },
  notes: { type: "string" },
  position: { type: "string" },
  "dry-run": { type: "boolean" },
  "explain-scope": { type: "boolean" },
  queue: { type: "boolean" },
  once: { type: "boolean" },
  dep: { type: "string" },
  repo: { type: "string" },
  variant: { type: "string" },
  github: { type: "string" },
  linear: { type: "string" },
  "linear-name": { type: "string" },
  slack: { type: "string" },
  "slack-handle": { type: "string" },
  "whatsapp-jid": { type: "string" },
  relationship: { type: "string" },
  "comms-style": { type: "string" },
  "comms-notes": { type: "string" },
  about: { type: "string" },
  item: { type: "string" },
  ticket: { type: "string" },
  worktree: { type: "string" },
  branch: { type: "string" },
  id: { type: "string" },
  holder: { type: "string" },
  "no-lease": { type: "boolean" },
  "spawn-failed": { type: "boolean" },



  "no-note": { type: "boolean" },




  architect: { type: "string" },
  reviewer: { type: "string" },
  checker: { type: "string" },
  resolutions: { type: "string" },
  "questions-resolved": { type: "boolean" },
  "no-check": { type: "string" },

  "no-flake-slot": { type: "string" },

  parallel: { type: "string" },

  "over-usage": { type: "string" },

  "no-pace": { type: "string" },

  "allow-paused": { type: "string" },

  "opus-high": { type: "string" },



  "no-trial": { type: "boolean" },
  raised: { type: "boolean" },
  a: { type: "string" },
  b: { type: "string" },
  "a-price": { type: "string" },
  "b-price": { type: "string" },
  x: { type: "string" },
  y: { type: "string" },
  forfeit: { type: "string" },
  void: { type: "boolean" },
  diffs: { type: "string" },
  rating: { type: "string" },
  label: { type: "string" },

  "tier-fit": { type: "string" },
  "tier-fit-why": { type: "string" },

  "ci-unchecked": { type: "string" },

  "owner-yes": { type: "boolean" },


  report: { type: "string" },
  gate: { type: "string" },
  all: { type: "boolean" },
  "all-launchers": { type: "boolean" },
  window: { type: "string" },
  refresh: { type: "boolean" },
  launcher: { type: "string" },
  "in-flight": { type: "boolean" },
  agent: { type: "boolean" },
  interactive: { type: "boolean" },
  brief: { type: "string" },
  note: { type: "string", short: "m" },
  force: { type: "boolean" },
  client: { type: "string" },
  "client-id": { type: "string" },
  "client-secret": { type: "string" },
  scopes: { type: "string" },
  to: { type: "string" },
  yes: { type: "boolean", short: "y" },

  resend: { type: "boolean" },
  subject: { type: "string" },
  cc: { type: "string" },
  "body-file": { type: "string" },

  "message-file": { type: "string" },

  version: { type: "string" },
  "reply-to": { type: "string" },
  confirm: { type: "boolean" },

  hash: { type: "string" },
  account: { type: "string" },
  attach: { type: "string", multiple: true },
  "no-attach": { type: "boolean" },
  name: { type: "string" },
  proxied: { type: "boolean" },


  floor: { type: "string" },
  date: { type: "string" },

  what: { type: "string" },
  cause: { type: "string" },
  fix: { type: "string" },
  "new-area": { type: "boolean" },

  doubt: { type: "string" },
  undo: { type: "string" },
  night: { type: "string" },
  add: { type: "string" },
  check: { type: "boolean" },
  tier: { type: "string" },
  range: { type: "string" },
  complexity: { type: "string" },
  effort: { type: "string" },
  profile: { type: "string" },
  answers: { type: "string" },
  shareable: { type: "string" },
  adguard: { type: "boolean" },
  router: { type: "boolean" },
  unattended: { type: "boolean" },
  issue: { type: "boolean" },
  map: { type: "string" },
  exec: { type: "string" },
  when: { type: "string" },
  overdue: { type: "boolean" },
  from: { type: "string" },
  triage: { type: "boolean" },
  file: { type: "string", multiple: true },
  "no-github": { type: "boolean" },
  repair: { type: "string" },
  "no-deliver": { type: "boolean" },
  book: { type: "string" },
  "external-id": { type: "string" },
  "id-number": { type: "string" },
  reveal: { type: "boolean" },
  category: { type: "string" },
  alias: { type: "string", multiple: true },
  secret: { type: "string" },
  confirmed: { type: "string" },

  criteria: { type: "string" },
  ref: { type: "string" },
  image: { type: "string", multiple: true },
  revises: { type: "string" },
  match: { type: "string" },
  replace: { type: "boolean" },
  path: { type: "string" },
  "issued-on": { type: "string" },
  bind: { type: "string" },

  "tls-cert": { type: "string" },
  "tls-key": { type: "string" },

  prebuilt: { type: "boolean" },

  app: { type: "string" },
  port: { type: "string" },
  staging: { type: "boolean" },
  session: { type: "string" },

  thread: { type: "string" },

  outcome: { type: "string" },
  "base-sha": { type: "string" },
  "claim-token": { type: "string" },
  "cancel-attempt": { type: "string" },
  "claim-version": { type: "string" },






  engine: { type: "string" },



  "t3-thread": { type: "string" },
  "t3-run": { type: "string" },
  "t3-host": { type: "string" },

  model: { type: "string" },
  error: { type: "string" },
  started: { type: "boolean" },
  ok: { type: "boolean" },
  failed: { type: "boolean" },
  "input-tokens": { type: "string" },
  "output-tokens": { type: "string" },
  "cache-creation-tokens": { type: "string" },
  "cache-read-tokens": { type: "string" },
  "total-tokens": { type: "string" },

  "pr-url": { type: "string" },

  "to-file": { type: "string" },
  truncate: { type: "boolean" },
  "verify-only": { type: "boolean" },
  "allow-missing-target-tables": { type: "boolean" },
  "allow-missing-target-columns": { type: "boolean" },
  out: { type: "string" },

  manifest: { type: "string" },

  dir: { type: "string" },
  list: { type: "boolean" },
  "keep-hourly": { type: "string" },
  "keep-daily": { type: "string" },
  "max-bytes": { type: "string" },


  as: { type: "string" },
  design: { type: "string" },
  "no-enforce": { type: "boolean" },
  on: { type: "string", multiple: true },
  off: { type: "string", multiple: true },

  "grant-role": { type: "string" },
  "no-grant": { type: "boolean" },

  target: { type: "string" },
  host: { type: "string" },
  unit: { type: "string" },
  sha: { type: "string" },
  result: { type: "string" },
  at: { type: "string" },

  "report-file": { type: "string" },


  "base-url": { type: "string" },
  access: { type: "string" },

  subagents: { type: "boolean" },
  "preview-groups": { type: "boolean" },

  peek: { type: "boolean" },

  read: { type: "string" },


  "once-at": { type: "string" },
  every: { type: "string" },
  cron: { type: "string" },
  prompt: { type: "string" },
  cmd: { type: "string" },
  cwd: { type: "string" },
  "ignore-good-night": { type: "boolean" },
  "while-building": { type: "boolean" },
  runs: { type: "string" },
} as const;

function requireApi(): never {
  throw new AppError("Signed-in commands require API mode");
}

export const HANDLERS: Record<string, (ctx: Ctx) => void | Promise<void>> = {
  add: cmdAdd,
  edit: cmdEdit,
  triage: cmdTriage,
  note: cmdNote,
  tag: cmdTag,
  untag: cmdUntag,
  "signin": requireApi,
  "whoami": requireApi,
  "signout": requireApi,
  "review-intake": requireApi,
  release: cmdRelease,
  tags: cmdTags,
  link: cmdLink,
  issue: cmdIssue,
  rm: cmdRm,
  start: cmdStart,
  ready: cmdReady,
  block: cmdBlock,
  unblock: cmdUnblock,
  close: cmdClose,
  reopen: cmdReopen,
  state: cmdState,
  next: cmdNext,
  status: cmdStatus,
  list: cmdList,
  show: cmdShow,
  brief: cmdBrief,
  search: cmdSearch,
  today: cmdToday,
  order: cmdOrder,
  focus: cmdFocus,
  project: cmdProject,
  wiki: cmdWiki,
  cursor: cmdCursor,
  config: cmdConfig,
  sync: cmdSync,
  alerts: cmdAlerts,
  jobs: cmdJobs,
  lease: cmdLease,
  ports: cmdPorts,
  agent: cmdAgent,
  agents: cmdAgents,
  inflight: cmdInflight,
  spinoff: cmdSpinoff,
  standup: cmdStandup,
  web: cmdWeb,
  cert: cmdCert,
  daemon: cmdDaemon,
  deploy: cmdDeploy,
  db: cmdDb,
  backup: cmdBackup,
  roadmap: cmdRoadmap,
  decision: cmdDecision,
  plan: (ctx) => cmdPlan(ctx, localPlans(ctx.store, { by: HUMAN_ACTOR })),
  staff: cmdStaff,
  capability: cmdCapability,
  doc: cmdDoc,
  learning: cmdLearning,
  memory: cmdMemory,
  "test-user": cmdTestUser,
  "review-miss": cmdReviewMiss,
  machine: cmdMachine,
  schedule: cmdSchedule,
  review: cmdReview,
  gate: cmdGate,
  person: cmdPerson,
  whois: cmdWhois,
  tournament: cmdTournament,
  ci: cmdCi,
  github: cmdGithub,
  overnight: cmdOvernight,
  night: cmdNight,
  flake: cmdFlake,
  models: cmdModels,
  "api-token": cmdApiToken,
  "project-move": cmdProjectMove,
  usage: cmdUsage,
  cloudflare: cmdCloudflare,
  log: cmdLog,
  secret: cmdSecret,
  env: cmdEnv,
  creds: cmdCreds,
  skills: cmdSkills,
  vision: cmdVision,
  t3: cmdT3,
  role: cmdRole,
  send: cmdSend,
  inbox: cmdInbox,
};

export const HELP = renderRootHelp();

export interface RunDeps {
  /** ob 183: the ssh seam, injected by tests so nothing ever shells out or touches the network. */
  exec?: RemoteExec;
  /** ob 353: the HTTP seam, injected by tests so the suite reaches no network and needs no token. */
  api?: { base?: string; token?: string; transport?: ApiTransport; download?: ApiDownload };
  /** Injected so a test never depends on where it ran (243: apiAdd infers project from this cwd). */
  cwd?: string;
  /** 420: google-auth seams (loopback / exchange / openUrl). Tests inject; no live Google. */
  googleAuth?: GoogleAuthDeps;
  /** ob 636: ssh seam for `ob deploy run`. Tests inject; production omits. */
  deploySsh?: (argv: readonly string[]) => { code: number };
  /** ob 1756: the fetch `ob cloudflare` uses, injected by tests so nothing reaches Cloudflare. */
  cloudflareFetch?: typeof fetch;
  /** The fetch the tunnel check asks Home Assistant with, injected by tests so nothing reaches it. */
  haFetch?: typeof fetch;
  /** OB-1808: how an API client waits on a host job. Tests inject; production omits. */
  hostJobWait?: HostJobWait;
  /** ob 1655: the fetch `ob creds check` uses, injected by tests so nothing reaches GitHub. */
  credsFetch?: typeof fetch;
  /** ob 1655: the fetch the `ob alerts --notify` Home Assistant push uses, injected by tests so nothing reaches HA. */
  notifyFetch?: typeof fetch;
}

/**
 * A read-only handle for the config a DISPATCH-TIME path resolution needs (217, `repo_checkouts`), taken
 * before any database is open and while the invocation is still headed for the server. The replica is the
 * client's copy of the authoritative config, so it answers first; the local database answers when there is
 * no replica yet (pre-cutover), and an empty in-memory one when neither can be opened, which degrades to
 * the `~/dev` lookup rather than failing a dispatch over a config read.
 */
function openForPathResolution(dbPath: string): Database {
  try {
    if (existsSync(replicaPath(dbPath))) return openReplicaForRead(dbPath);
  } catch {

  }
  try {
    return new Database(dbPath, { readonly: true });
  } catch {
    return new Database(":memory:");
  }
}

/**
 * OS-290: the command word, found before the strict parse so a core command never imports a plugin. Read
 * against the core FLAGS, so a core value flag before the word (`--db <path>`) is skipped. Plugin flags
 * come after the word. Undefined for a bare `ob` or `ob --help`.
 */
function commandWord(argv: string[]): string | undefined {
  try {
    return parseArgs({ args: argv, options: FLAGS, allowPositionals: true, strict: false }).positionals[0];
  } catch {
    return undefined;
  }
}

/** OS-290: a core command word (not `help`). It never loads plugins, and its run takes no extra await. */
function isCoreWord(word: string | undefined): boolean {
  return word !== undefined && word !== "help" && Object.hasOwn(HANDLERS, word);
}

/** OS-290: the command plugins, for a word no core handler owns. */
function loadPluginsForRun(): Promise<CommandPluginRegistry> {
  return loadCommandPlugins({

    reserved: (name) => name === "help" || name === "environment" || Object.hasOwn(HANDLERS, name),
    coreFlags: FLAGS,
  });
}

/** The root help, then one `Plugin: <name>` group per loaded plugin (none: the core text unchanged). */
function withPluginGroups(rootHelp: string, plugins: CommandPluginRegistry): string {
  const groups = renderPluginHelp(plugins.groups);
  return groups ? `${rootHelp}\n${groups}` : rootHelp;
}

export async function run(argv: string[], deps: RunDeps = {}): Promise<number> {

  const plugins = isCoreWord(commandWord(argv)) ? emptyCommandPlugins() : await loadPluginsForRun();

  const flagTable = commandWord(argv) === "plan"
    ? { ...FLAGS, out: { type: "boolean" as const }, clear: { type: "string" as const, multiple: true as const } }
    : Object.keys(plugins.flags).length > 0 ? { ...FLAGS, ...plugins.flags } : FLAGS;
  let parsed;
  try {
    parsed = parseArgs({ args: expandSkillsFixFlag(expandVisionPairFlags(expandScheduleOnceFlag(argv, flagTable)), flagTable), options: flagTable, allowPositionals: true, strict: true });
  } catch (err) {
    process.stderr.write(`error: ${(err as Error).message}\n`);
    return 2;
  }
  const flags = parsed.values as unknown as Flags;
  const positionals = parsed.positionals;
  const command = positionals[0];




  if (flags.help || command === "help") {
    const helpArgs = command === "help" ? positionals.slice(1) : positionals;
    const pluginHelp = helpArgs[0] === undefined ? undefined : plugins.commands.get(helpArgs[0]);
    const moved = pluginHelp || helpArgs[0] === undefined ? null : movedCommandHint(helpArgs[0]);
    if (moved) {
      process.stderr.write(`${moved}\n`);
      return 2;
    }
    const resolved = pluginHelp
      ? resolvePluginCommandHelp(helpArgs[0]!, helpArgs[1], pluginHelp.help)
      : resolveHelp(helpArgs);
    if ("error" in resolved) {
      process.stderr.write(`error: ${resolved.error}\n`);
      return 2;
    }
    console.log(helpArgs.length === 0 ? withPluginGroups(resolved.text, plugins) : resolved.text);
    return 0;
  }
  if (!command) {
    console.log(withPluginGroups(HELP, plugins));
    return 2;
  }


  const pluginCommand = plugins.commands.get(command);
  const handler = pluginCommand?.handler ?? HANDLERS[command];
  if (!handler) {

    const moved = movedCommandHint(command);
    process.stderr.write(moved ? `${moved}\n` : `error: unknown command '${command}'\n`);
    return 2;
  }

  const mode = modeFromFlags(flags);
  resetPrintedBytes();









  const apiMode = pluginCommand?.api
    ? ({ kind: "single", base: pluginCommand.api } as const)
    : deps.api?.base
      ? ({ kind: "single", base: deps.api.base } as const)
      : resolveApiMode();
  if (apiMode) {
    return await runApi({
      command,
      args: positionals.slice(1),
      flags,
      base: apiMode.kind === "single" ? apiMode.base : (apiMode.config.home ?? apiMode.config.team)!.url,
      servers: apiMode.kind === "servers" ? apiMode.config : undefined,
      transport: deps.api?.transport,
      download: deps.api?.download,
      token: deps.api?.token,
      access: pluginCommand?.api ? null : undefined,
      cwd: deps.cwd,
      googleAuth: deps.googleAuth,
      deploySsh: deps.deploySsh,
      cloudflareFetch: deps.cloudflareFetch,
      hostJobWait: deps.hostJobWait,


      localHandler: handler,

      pluginHandler: pluginCommand?.handler,

      pluginApiHandler: pluginCommand?.apiHandler,
    });
  }

  if (handler === requireApi) {
    process.stderr.write("error: Signed-in commands require API mode\n");
    return 1;
  }
  if (flags.server !== undefined) {
    process.stderr.write("error: --server needs a servers file naming a home and a team server (see 'ob help environment', OB_SERVERS_FILE)\n");
    return 2;
  }

  const dbPath = resolveDbPath(flags.db);




  let remoteHost: string | null;
  try {
    remoteHost = configuredRemoteHost(dbPath);
  } catch (err) {

    if (!(err instanceof RemoteConfigUnreadable)) throw err;
    process.stderr.write(`error: ${err.message}\n`);
    return 1;
  }
  if (remoteHost && isHop()) {

    process.stderr.write(`error: ${hopGuardMessage(remoteHost)}\n`);
    return 1;
  }



  if (pluginCommand && remoteHost) {
    return await runWithRefusingStore(command, pluginCommand.handler, mode, flags, positionals.slice(1));
  }
  const plan = pluginCommand
    ? { mode: "local" as const, host: remoteHost, reason: "command plugin: runs on this machine" }
    : planExecution({
        command,
        args: positionals.slice(1),
        flags: flags as unknown as Record<string, unknown>,
        host: remoteHost,
        hop: isHop(),
      });




  if (plan.mode === "refused") {
    process.stderr.write(`error: ${plan.reason}\n`);
    return 1;
  }


  const replicaIfAny = () => (existsSync(replicaPath(dbPath)) ? openReplicaForRead(dbPath) : null);
  if (plan.mode === "remote" && plan.host) {






    const exec = deps.exec ?? sshExec();


    try {
      await refuseRemoteAtNight({ command, args: positionals.slice(1), host: plan.host, exec, replica: replicaIfAny, warn });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      process.stderr.write(`error: ${err.message}\n`);
      return 1;
    }
    const resolver = openForPathResolution(dbPath);
    let spinoff;
    try {

      try {
        const raw = flags as unknown as Record<string, unknown>;
        const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
        await refuseOverUsageBeforeDispatch(resolver, command, positionals.slice(1), str(raw["over-usage"]), str(raw["no-pace"]));
      } catch (err) {
        if (!(err instanceof AppError) && !(err instanceof UsageError)) throw err;
        process.stderr.write(`error: ${err.message}\n`);
        return err instanceof UsageError ? 2 : 1;
      }

      const enqueueRef = flags.repo === undefined ? spinoffEnqueueRef(command, positionals.slice(1)) : null;
      const fromProject = enqueueRef ? await ticketProjectRepoFor(resolver, enqueueRef) : null;
      if (fromProject) process.stderr.write(`${fromProject.notice}\n`);
      spinoff = rewriteSpinoffRepoArgv({
        argv,
        command,
        args: positionals.slice(1),
        flags: flags as unknown as Record<string, unknown>,
        db: resolver,
        ticketRepo: fromProject?.repo,
      });
    } finally {
      resolver.close();
    }
    if (spinoff.error) {
      process.stderr.write(`error: ${spinoff.error}\n`);
      return 1;
    }
    const dispatch = rewriteAddProjectArgv({
      argv: spinoff.argv,
      command,
      flags: flags as unknown as Record<string, unknown>,
    });
    if (dispatch.error) {
      process.stderr.write(`error: ${dispatch.error}\n`);
      return 1;
    }
    const result = exec.stream(plan.host, withLaunchHost(command, positionals.slice(1), dispatch.argv));
    if (result.connectionFailed) {



      process.stderr.write(`error: ${unreachableMessage(plan.host, dispatch.argv)}\n`);
      return 1;
    }


    markReplicaDirty(dbPath);
    return result.code;
  }

  let replicaStale: string | null = null;


  if ((plan.mode === "replica" || plan.mode === "split") && plan.host) {
    const exec = deps.exec ?? sshExec();
    const missing = !existsSync(replicaPath(dbPath));
    let unreachable = false;



    if (!flags.local && (missing || readMeta(dbPath).dirty)) {
      const outcome = refreshReplica({ dbPath, host: plan.host, exec });
      unreachable = outcome.error !== null;
    }
    const notice = stalenessNotice({ meta: readMeta(dbPath), unreachable });
    replicaStale = notice.message;


    if (plan.mode === "split") {
      try {
        await refuseRemoteAtNight({ command, args: positionals.slice(1), host: plan.host, exec, replica: replicaIfAny, warn });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        process.stderr.write(`error: ${err.message}\n`);
        return 1;
      }
    }
  }










  const servedFromPostgres =
    plan.mode === "local" && resolveStoreKind() === "postgres" && (isPostgresServable(command) || pluginCommand !== undefined);

  let db;
  let store: Store | undefined;
  try {




    if (resolveStoreKind() === "postgres" && (plan.mode === "replica" || plan.mode === "split")) {
      throw new AppError(replicaUnderPostgresMessage(`'ob ${command}'`, plan.host));
    }
    if (servedFromPostgres) {


      db = unusableSqliteHandle(`'ob ${command}'`);
      store = await commandStore(db, { idleTimeout: postgresIdleTimeoutForCommand(command) });
    } else if (plan.mode === "replica" || plan.mode === "split") db = openReplicaForRead(dbPath);


    else if (plan.mode === "nodb") db = new Database(":memory:");



    else db = openDb(dbPath, { what: `'ob ${command}'` });
  } catch (err) {
    process.stderr.write(`error: ${(err as Error).message}\n`);
    return 1;
  }


  if (replicaStale) process.stderr.write(`${replicaStale}\n`);




  let dispatchedWrite = false;
  const writer =
    plan.mode === "split" && plan.host ? remoteWriter(plan.host, deps.exec ?? sshExec()) : null;







  const activeStore = store ?? sqliteStoreFor(db);

  const ctx: Ctx = {
    db,
    store: activeStore,
    dbPath,
    mode,
    flags,
    args: positionals.slice(1),
    deploySsh: deps.deploySsh,
    cloudflareFetch: deps.cloudflareFetch,
    haFetch: deps.haFetch,
    credsFetch: deps.credsFetch,
    notifyFetch: deps.notifyFetch,


    ...(writer
      ? {
          remote: {
            write(argv: string[]) {
              dispatchedWrite = true;
              return writer.write(argv);
            },
          },
        }
      : {}),
  };



  try {

    if (!(plan.mode === "split" && plan.host)) await refuseAtNight(command, ctx.args, async () => (await readNightLock(activeStore)).lock?.until ?? null, warn);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    process.stderr.write(`error: ${err.message}\n`);
    return 1;
  }
















  const job = plan.mode === "local" && !(command === "cloudflare" && flags.floor)
    ? jobForInvocation(command, ctx.args, flags as unknown as Record<string, unknown>)
    : null;
  if (job) await recordJobAttempt(activeStore, job);

  try {
    await handler(ctx);
    let code = ctx.exit ?? 0;





    let jobError: string | null = code === 0 ? null : `exit ${code}`;
    if (mode === "json" && code === 0 && printedBytes() === 0) {
      process.stderr.write(`error: '${command}' produced no --json output (this is a bug in ob, not in the caller)\n`);
      code = 1;
      jobError = "no --json output";
    }







    if (job) await recordJobResult(activeStore.kind === "postgres" ? await getStore() : activeStore, job, { ok: code === 0, error: jobError });
    return code;
  } catch (err) {
    if (job) await recordJobResult(activeStore.kind === "postgres" ? await getStore() : activeStore, job, { ok: false, error: (err as Error).message });
    if (err instanceof UsageError) {
      process.stderr.write(`error: ${err.message}\n`);
      return 2;
    }
    if (err instanceof AppError) {
      process.stderr.write(`error: ${err.message}\n`);
      return 1;
    }
    process.stderr.write(`error: ${(err as Error).message}\n`);
    return 1;
  } finally {
    db.close();


    if (activeStore.kind === "postgres") await resetStore();


    if (dispatchedWrite) markReplicaDirty(dbPath);
  }
}
