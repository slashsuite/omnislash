import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import type { Ctx } from "../../../../apps/cli/src/ctx.ts";
import { UsageError, AppError } from "../../../../apps/cli/src/errors.ts";
import { print, warn } from "../../../../apps/cli/src/output.ts";
import { recordDecision, type DecisionOpts } from "../../../../apps/cli/src/decisions.ts";
import type { Store } from "../../../../apps/cli/src/db/store.ts";
import type { Database } from "bun:sqlite";
import { ticketItemIdFor } from "../spinoff-item.ts";
import { agentNoteText } from "../spinoff-state-reason.ts";
import { withStatusWord } from "../spinoff-vocab.ts";
import {
  acquireLease,
  DEFAULT_LEASE_TTL_S,
  formatHold,
  formatNotHeld,
  heartbeatLease,
  LeaseExpiredError,
  formatReacquiredLeases,
  formatLostLease,
  lostLeasesOf,
  sweepExpiredLeases,
  heartbeatLeasesByHolder,
  leaseHolderId,
  leaseStatus,
  liveHold,
  normalizeLeaseResource,
  recordedHold,
  releaseLease,
  waitUntilAcquired,
  LeaseWaitSignalled,
} from "../lease.ts";
import { planLeaseRun, runUnderLease } from "../lease-run.ts";
import { leaseWaitTitle } from "../lease-wait-title.ts";
import {
  AGENT_STATUSES,
  DEFAULT_AGENT_STATUS,
  DEFAULT_AGENT_TTL_S,
  agentStateLabel,
  parseAgentStatus,
  registerAgent,
  heartbeatAgent,
  getAgent,
  listAgents,
  agentsActiveWithin,
  tabTitleEscape,
  effectiveLauncher,
  resetAgentsAndLeases,
  formatAgentsReset,
} from "../agent.ts";
import { isLauncherName, launcherRejection, agentLauncherMap, recordSpinoffSpawnFailure, listSpinoffs } from "./spinoff.ts";
import { listProjects } from "../../../../apps/cli/src/project.ts";
import { composeInflight, emitInflight, findInflightProject } from "../inflight.ts";
import { titleSyncWarning } from "../../../../apps/cli/src/t3/dispatch.ts";
import { claimTicketLease, finishAgent, legTicketFor } from "../agent-register.ts";

function holderId(): string {
  return leaseHolderId();
}

/**
 * Put a lifecycle event that is not an ITEM status move onto the ticket's decision trail (1515), e.g. an
 * agent retiring or a lease being forced. The ticket ref resolves through the same identity the dispatch
 * used, so the trail lands on the item the ticket really is. Never throws: a missing item or a failed
 * write is a note beside the event, not a reason to fail it.
 */
async function recordTicketDecision(
  db: Database | Store,
  ticketRef: string | null | undefined,
  from: string,
  to: string,
  decision: DecisionOpts,
): Promise<void> {
  if (!ticketRef) return;
  try {
    const itemId = await ticketItemIdFor(db, ticketRef);
    if (!itemId) return;
    await recordDecision(db, itemId, from, to, decision);
  } catch (e) {


    warn(`decision not recorded for ${ticketRef}: ${(e as Error).message}`);
  }
}

/** Human line for `ob agent done`: what went, what this agent released, what it must not drop (341). */
function formatAgentDone(id: string, removed: boolean, released: string[], kept: string[]): string {
  const bits = [removed ? `done ${id}` : `no agent '${id}'`];
  if (released.length) bits.push(`released ${released.join(", ")}`);
  if (kept.length) bits.push(`kept ${kept.join(", ")}`);
  return bits.join(", ");
}

/** Best-effort branch + worktree root from the cwd git repo (undefined off-repo). */
function gitInfo(cwd: string): { branch?: string | undefined; worktree?: string | undefined } {
  const run = (args: string[]): string | undefined => {
    try {
      const p = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" });
      if (p.exitCode !== 0) return undefined;
      const out = new TextDecoder().decode(p.stdout).trim();
      return out.length > 0 ? out : undefined;
    } catch {
      return undefined;
    }
  };
  return { branch: run(["rev-parse", "--abbrev-ref", "HEAD"]), worktree: run(["rev-parse", "--show-toplevel"]) };
}





export async function cmdAgent(ctx: Ctx): Promise<void> {


  const store = ctx.store ?? ctx.db;
  const sub = ctx.args[0];
  const flag = (k: string): string | undefined => {
    const v = (ctx.flags as Record<string, unknown>)[k];
    return typeof v === "string" ? v : undefined;
  };

  if (sub === "active") {

    const min = ctx.flags.within ? Number(ctx.flags.within) : 20;
    if (!Number.isFinite(min) || min <= 0) throw new UsageError("agent active --within must be a positive number of minutes");
    const n = await agentsActiveWithin(store, min * 60 * 1000);
    const active = n > 0;
    if (ctx.mode === "json") print(JSON.stringify({ active, count: n, within_min: min }));
    else print(active ? `active (${n} within ${min}m)` : `dormant (none within ${min}m)`);
    return;
  }

  if (sub === "register") {



    const rawStatus = flag("status");
    const status = rawStatus ? parseAgentStatus(rawStatus) : null;
    if (rawStatus && !status) {
      throw new UsageError(`--status must be one of ${AGENT_STATUSES.join("|")}`);
    }










    const spawnFailed = ctx.flags["spawn-failed"] === true;
    const ttlS = ctx.flags.ttl ? Number(ctx.flags.ttl) : DEFAULT_AGENT_TTL_S;
    if (!Number.isFinite(ttlS) || ttlS <= 0) {
      throw new UsageError("agent register --ttl must be a positive number of seconds");
    }


    const launcher = flag("launcher");
    if (launcher && !isLauncherName(launcher)) {
      throw new UsageError(launcherRejection("--launcher", launcher));
    }
    const id = flag("id") ?? holderId();
    const git = gitInfo(process.cwd());
    const existingAgent = await getAgent(store, id);



    const ticket = await legTicketFor(store, id, flag("ticket") ?? existingAgent?.ticket ?? null);



















    await claimTicketLease(store, {
      id,
      ticket,
      ttlS,
      holder: typeof ctx.flags.holder === "string" ? ctx.flags.holder : null,
      noLease: ctx.flags["no-lease"] === true,
    });
    const row = await registerAgent(store, {
      id,
      ticket,
      worktree: flag("worktree") ?? git.worktree ?? null,
      branch: flag("branch") ?? git.branch ?? null,



      status: status ?? (existingAgent ? null : DEFAULT_AGENT_STATUS),
      note: flag("note") ?? null,
      launcher: launcher ?? null,




      sessionId: flag("session") ?? null,
      ttlS,
    });
    const spinoffRow = spawnFailed
      ? await recordSpinoffSpawnFailure(store, id, flag("note") ?? "spawn produced no session")
      : null;



    const titleWarning = await titleSyncWarning(row, status);
    if (titleWarning) warn(titleWarning);
    if (ctx.mode === "json") print(JSON.stringify(spawnFailed ? { ...row, spinoff: spinoffRow && withStatusWord(spinoffRow) } : row, null, 2));
    else if (ctx.mode === "quiet") print(row.id);
    else {
      print(`registered ${row.id} — ${row.status}${row.ticket ? ` on ${row.ticket}` : ""}`);
      if (spinoffRow) {
        print(
          spinoffRow.retrying
            ? `  spinoff ${spinoffRow.ticket} re-queued after ${spinoffRow.attempts} failed launch${spinoffRow.attempts === 1 ? "" : "es"}; the next drain launches it again`
            : `  spinoff ${spinoffRow.ticket} marked failed after ${spinoffRow.attempts} failed launches; re-enqueue it by hand once you know why`,
        );
      } else if (spawnFailed) {
        print(`  no launched spinoff under '${id}': nothing to re-queue`);
      }

      if (process.stdout.isTTY) {
        const title = tabTitleEscape(row.status, row.ticket);
        if (title) process.stdout.write(title);
      }
    }
    return;
  }

  if (sub === "heartbeat") {
    const id = ctx.args[1] ?? flag("id") ?? holderId();
    if (!(await heartbeatAgent(store, id))) throw new AppError(`no agent '${id}'`);


    const { reacquired } = await heartbeatLeasesByHolder(store, id);
    if (reacquired.length > 0) warn(`note: ${formatReacquiredLeases(id, reacquired)}`);

    const lost = await lostLeasesOf(store, (await getAgent(store, id))!);
    for (const hold of lost) warn(formatLostLease(hold));
    if (ctx.mode !== "quiet") print(`beat ${id}`);
    if (lost.length > 0) ctx.exit = 1;
    return;
  }

  if (sub === "done") {
    const id = ctx.args[1] ?? flag("id") ?? holderId();






    const agent = await getAgent(store, id);
    const { done: removed, released, kept } = await finishAgent(store, id, {
      noLease: ctx.flags["no-lease"] === true,
    });


    await recordTicketDecision(store, agent?.ticket, `agent ${id}`, "done", {
      note: ctx.flags.note,
      actor: ctx.flags.holder ?? id,
    });
    if (ctx.mode === "json") {
      print(JSON.stringify({ id, done: removed, released, kept }, null, 2));
    } else if (ctx.mode !== "quiet") {
      print(formatAgentDone(id, removed, released, kept));
    }
    return;
  }

  throw new UsageError(`unknown agent subcommand '${sub ?? ""}' (register|heartbeat|done)`);
}

export async function cmdAgents(ctx: Ctx): Promise<void> {
  const store = ctx.store ?? ctx.db;
  const sub = ctx.args[0];
  if (sub === "reset") {
    if (ctx.args[1] !== undefined) {
      throw new UsageError(`unexpected argument '${ctx.args[1]}' (agents reset [--dry-run])`);
    }
    const dryRun = ctx.flags["dry-run"] === true;
    const report = await resetAgentsAndLeases(store, { dryRun });
    if (ctx.mode === "json") {
      print(JSON.stringify({ dry_run: dryRun, agents: report.agents, leases: report.leases }, null, 2));
      return;
    }
    if (ctx.mode === "quiet") {
      print([...report.agents, ...report.leases].join("\n"));
      return;
    }
    print(formatAgentsReset(report, dryRun));
    return;
  }
  if (sub !== undefined) {
    throw new UsageError(`unknown agents subcommand '${sub}' (reset)`);
  }
  const all = await listAgents(store, { includeExpired: ctx.flags.all === true });



  const fromSpinoff = await agentLauncherMap(store);
  const rows = all.map((r) => ({ ...r, launcher: effectiveLauncher(r, fromSpinoff.get(r.id)) }));
  if (ctx.mode === "json") {
    print(JSON.stringify(rows, null, 2));
    return;
  }
  if (ctx.mode === "quiet") {
    print(rows.map((r) => r.id).join("\n"));
    return;
  }
  if (rows.length === 0) {
    print("no active agents");
    return;
  }
  print(
    rows
      .map((r) => {
        const state = r.expired ? "expired" : agentStateLabel(r.status, r.run);
        const note = r.note ? `\t— ${agentNoteText(r.status ?? "", r.note)}` : "";
        return `${r.id}\t${state}\t${r.launcher ?? "-"}\t${r.ticket ?? "-"}\t${r.branch ?? "-"}\tbeat ${r.heartbeat_at}${note}`;
      })
      .join("\n"),
  );
}





/** `ob inflight [--project p]`: every live builder and live `ticket:`/`repo:` lease, with user, thread and age. A read. */
export async function cmdInflight(ctx: Ctx): Promise<void> {
  const store = ctx.store ?? ctx.db;
  if (ctx.args[0] !== undefined) throw new UsageError(`unexpected argument '${ctx.args[0]}' (inflight [--project <p>])`);
  const projects = await listProjects(store);
  const name = ctx.flags.project;
  const only = name ? findInflightProject(name, projects) : null;
  if (name && !only) throw new UsageError(`no project '${name}'`);
  const view = composeInflight({ spinoffs: await listSpinoffs(store), leases: await leaseStatus(store), projects, only });
  emitInflight(view, ctx.mode, print);
}





export async function cmdLease(ctx: Ctx): Promise<void> {
  const store = ctx.store ?? ctx.db;
  const sub = ctx.args[0];



  const holderOf = (): string => {
    const v = ctx.flags.holder;
    return typeof v === "string" && v.trim() ? v.trim() : holderId();
  };
  if (sub === "acquire") {


    const resource = ctx.args[1] ? normalizeLeaseResource(ctx.args[1]) : undefined;
    if (!resource) throw new UsageError("lease acquire requires a <resource>");
    const ttlS = ctx.flags.ttl ? Number(ctx.flags.ttl) : DEFAULT_LEASE_TTL_S;
    if (!Number.isFinite(ttlS) || ttlS <= 0) {
      throw new UsageError(`lease acquire --ttl must be a positive number of seconds`);
    }
    const holder = holderOf();
    const wait = ctx.flags.wait === true;
    const attempt = () => acquireLease(store, resource, holder, ttlS);
    let result: Awaited<ReturnType<typeof attempt>>;
    try {
      result = wait ? await waitUntilAcquired(attempt, { resource, log: warn, title: leaseWaitTitle(resource, warn) }) : await attempt();
    } catch (err) {

      if (!(err instanceof LeaseWaitSignalled)) throw err;
      ctx.exit = err.exitCode;
      return;
    }
    const hold = result.ok ? null : await liveHold(store, resource);
    if (ctx.mode === "json") {
      print(JSON.stringify({ resource, ...result, hold }, null, 2));
    } else if (ctx.mode === "quiet") {
      if (result.ok) print(holder);
    } else if (result.ok) {
      print(`acquired ${resource} (holder ${result.holder}, ttl ${ttlS}s)`);
    } else {
      print(`denied: ${hold ? formatHold(hold) : `${resource} held by ${result.holder}`}`);
    }
    if (!result.ok) ctx.exit = 1;
    return;
  }
  if (sub === "run") {
    const { resource, holder, command, ttlS, heartbeatMs, capS } = planLeaseRun(ctx.args, ctx.flags);
    ctx.exit = await runUnderLease({
      resource,
      holder,
      command,
      heartbeatMs,
      capS,
      io: {
        acquire: () => acquireLease(store, resource, holder, ttlS),
        release: () => releaseLease(store, resource, holder),
      },
      log: warn,
    });
    return;
  }
  if (sub === "release") {
    const resource = ctx.args[1] ? normalizeLeaseResource(ctx.args[1]) : undefined;
    if (!resource) throw new UsageError("lease release requires a <resource>");
    const holder = holderOf();


    const force = ctx.flags.force === true;

    const recorded = await recordedHold(store, resource);
    const released = await releaseLease(store, resource, holder, force);



    if (released && (force || ctx.flags.note)) {
      const ticketRef = resource.startsWith("ticket:") ? resource.slice("ticket:".length) : null;
      await recordTicketDecision(store, ticketRef, `lease ${resource}`, force ? "released (forced)" : "released", {
        note: ctx.flags.note,
        actor: holder,
      });
    }
    if (ctx.mode === "json") {
      print(JSON.stringify({ resource, released, holder, force, recorded }, null, 2));
    } else if (ctx.mode !== "quiet") {
      if (released) print(force ? `released ${resource} (forced)` : `released ${resource}`);
      else print(formatNotHeld("release", resource, holder, recorded));
    }


    if (!released) ctx.exit = 1;
    return;
  }
  if (sub === "heartbeat") {
    const resource = ctx.args[1] ? normalizeLeaseResource(ctx.args[1]) : undefined;
    if (!resource) throw new UsageError("lease heartbeat requires a <resource>");
    const holder = holderOf();
    const recorded = await recordedHold(store, resource);

    let beat = false;
    let expired: LeaseExpiredError | null = null;
    try {
      beat = await heartbeatLease(store, resource, holder);
    } catch (err) {
      if (!(err instanceof LeaseExpiredError)) throw err;
      expired = err;
    }
    if (ctx.mode === "json") {
      print(JSON.stringify({ resource, beat, holder, recorded, ...(expired ? { error: expired.name } : {}) }, null, 2));
    } else if (ctx.mode !== "quiet") {
      if (beat) print(`beat ${resource} (holder ${holder})`);
      else if (expired) print(expired.message);
      else print(formatNotHeld("heartbeat", resource, holder, recorded));
    }
    if (!beat) ctx.exit = 1;
    return;
  }
  if (sub === "status" || sub === undefined) {

    const swept = await sweepExpiredLeases(store);
    if (swept.length > 0 && ctx.mode !== "quiet" && ctx.mode !== "json") {
      warn(`swept ${swept.length} lease(s) expired for over a day: ${swept.join(", ")}`);
    }
    const rows = await leaseStatus(store);
    if (ctx.mode === "json") {
      print(JSON.stringify(rows, null, 2));
      return;
    }
    if (ctx.mode === "quiet") {
      print(rows.map((r) => r.resource).join("\n"));
      return;
    }
    if (rows.length === 0) {
      print("no active leases");
      return;
    }
    print(
      rows
        .map((r) => {
          const state = r.expired ? "expired" : "held";
          return `${r.resource}\t${state}\t${r.holder ?? "-"}\tttl=${r.ttl_s ?? "-"}s\tsince ${r.acquired_at ?? "-"}\tbeat ${r.heartbeat_at ?? "-"}`;
        })
        .join("\n"),
    );
    return;
  }
  throw new UsageError(`unknown lease subcommand '${sub}' (acquire|run|release|heartbeat|status)`);
}





export interface PlistOpts {
  logPath: string;
  /** StartInterval in seconds (mutually exclusive with calendar). */
  interval?: number;
  /** StartCalendarInterval time-of-day (mutually exclusive with interval). */
  calendar?: { hour: number; minute: number };
  /** StartCalendarInterval day-of-month (1-31) — combine with calendar for a monthly job. */
  dayOfMonth?: number;
  /** StartCalendarInterval weekday (0/7=Sun … 6=Sat) — combine with calendar for a weekly job. */
  weekday?: number;
  runAtLoad?: boolean;
  /** KeepAlive — relaunch if the process exits. For persistent jobs (a long-running server), not periodic ones. */
  keepAlive?: boolean;
  /** PATH for the job's EnvironmentVariables — launchd's default PATH lacks bun and the tools (wt/git) the jobs shell out to. */
  envPath?: string;
  /** HOME for the job's EnvironmentVariables. Required with envPath: without it the ob wrapper skips ~/.cloudflare_warp_ca.pem and bun fetch dies (601). */
  envHome?: string;
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Render a launchd LaunchAgent plist as a string. Pure — no filesystem access. */
export function renderPlist(label: string, args: string[], opts: PlistOpts): string {
  const progArgs = args.map((a) => `      <string>${xmlEscape(a)}</string>`).join("\n");
  let schedule: string;
  if (opts.interval !== undefined) {
    schedule = `    <key>StartInterval</key>\n    <integer>${opts.interval}</integer>`;
  } else if (opts.calendar) {
    const day =
      opts.dayOfMonth !== undefined
        ? `      <key>Day</key>\n      <integer>${opts.dayOfMonth}</integer>\n`
        : "";
    const weekday =
      opts.weekday !== undefined
        ? `      <key>Weekday</key>\n      <integer>${opts.weekday}</integer>\n`
        : "";
    schedule =
      `    <key>StartCalendarInterval</key>\n` +
      `    <dict>\n` +
      day +
      weekday +
      `      <key>Hour</key>\n      <integer>${opts.calendar.hour}</integer>\n` +
      `      <key>Minute</key>\n      <integer>${opts.calendar.minute}</integer>\n` +
      `    </dict>`;
  } else {
    schedule = "";
  }
  const env = opts.envPath
    ? `    <key>EnvironmentVariables</key>\n    <dict>\n      <key>HOME</key>\n      <string>${xmlEscape(opts.envHome ?? homedir())}</string>\n      <key>PATH</key>\n      <string>${xmlEscape(opts.envPath)}</string>\n    </dict>\n`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${xmlEscape(label)}</string>
    <key>ProgramArguments</key>
    <array>
${progArgs}
    </array>
${env}    <key>RunAtLoad</key>
    <${opts.runAtLoad ? "true" : "false"}/>
${opts.keepAlive ? "    <key>KeepAlive</key>\n    <true/>\n" : ""}${schedule}
    <key>StandardOutPath</key>
    <string>${xmlEscape(opts.logPath)}</string>
    <key>StandardErrorPath</key>
    <string>${xmlEscape(opts.logPath)}</string>
</dict>
</plist>
`;
}

export interface DaemonJob {
  job: string;
  label: string;
  args: string[];
  opts: PlistOpts;
}

export function daemonJobs(home: string): DaemonJob[] {
  const ob = join(home, ".local", "bin", "ob");
  const logDir = join(home, ".local", "share", "omnislash", "logs");


  const envPath = [dirname(process.execPath), process.env.PATH]
    .filter((p): p is string => Boolean(p))
    .join(":");
  const mk = (job: string, args: string[], schedule: Partial<PlistOpts>): DaemonJob => ({
    job,
    label: `com.omnislash.${job}`,
    args: [ob, ...args],
    opts: { logPath: join(logDir, `${job}.log`), runAtLoad: false, envPath, envHome: home, ...schedule },
  });
  return [
    mk("gmail-sync", ["gmail", "sync"], { interval: 300 }),
    mk("cal-sync", ["cal", "sync"], { interval: 900 }),
    mk("alerts", ["alerts", "--digest", "--notify"], { calendar: { hour: 8, minute: 0 } }),
    mk("web", ["web", "--prebuilt"], { keepAlive: true, runAtLoad: true }),
    mk("whatsapp-bridge", ["whatsapp", "bridge", "run"], { keepAlive: true, runAtLoad: true }),
    mk("whatsapp-sync", ["whatsapp", "sync"], { interval: 60 }),
    mk("backup", ["backup"], { calendar: { hour: 3, minute: 15 }, dayOfMonth: 1 }),
    mk("cert-renew", ["cert", "renew"], { calendar: { hour: 3, minute: 40 } }),
    mk("tunnel-check", ["cloudflare", "tunnels"], { calendar: { hour: 7, minute: 30 } }),
    mk("creds-check", ["creds", "check", "--all"], { calendar: { hour: 7, minute: 45 } }),
    mk("role-tick", ["role", "tick"], { interval: 900 }),
    mk("settle-sweep", ["t3", "settle-sweep"], { interval: 1800 }),
    mk("ci-main", ["ci", "main", "--notify"], { interval: 3600 }),
  ];
}

/**
 * The jobs a GUI client runs. Since ob 1589 `ob spinoff <ref>` opens its T3 thread in the same invocation, so the 45s
 * `spinoff-drain` poll retired. `role-tick` (OS-67) runs here because a pass may open a role run, and runs open on the
 * caller's own T3, which the server does not have. `settle-sweep` (OS-288) runs here for the same reason: the threads it
 * settles are on this machine's T3.
 */
const MAC_DAEMON_JOBS = new Set<string>(["role-tick", "settle-sweep"]);

/** Whether a declared job runs on a client, not the server, so the server's job_run table never sees its runs. */
export function isClientJob(job: string): boolean {
  return MAC_DAEMON_JOBS.has(job);
}

/**
 * Client jobs an older `ob daemon install` wrote and this one no longer does (ob 1589). Install and
 * uninstall both remove a leftover unit/plist, so a machine that re-runs either one stops polling.
 */
export const RETIRED_CLIENT_JOBS: readonly string[] = ["spinoff-drain"];

const NO_CLIENT_JOBS =
  "no client jobs remain: ob spinoff <ref> launches its T3 thread immediately (ob 1589), so nothing polls on this machine";

/** Jobs `ob daemon install` writes on a GUI client. Mac LaunchAgent / Linux systemd --user (448/457/664). */
export function macDaemonJobs(home: string): DaemonJob[] {
  return daemonJobs(home).filter((j) => MAC_DAEMON_JOBS.has(j.job));
}

export function systemdUserUnit(job: string): string {
  return `omnislash-${job}`;
}

export function systemdUserDir(home: string): string {
  return join(home, ".config", "systemd", "user");
}

function systemdQuote(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function execStartLine(args: string[]): string {
  return args.map((a) => (/[\s"]/.test(a) ? `"${systemdQuote(a)}"` : a)).join(" ");
}

/** systemd --user oneshot for a GUI-local interval job. Pure — no filesystem access. */
export function renderSystemdUserService(job: DaemonJob): string {
  const unit = systemdUserUnit(job.job);
  const home = job.opts.envHome ?? "";
  const envPath = job.opts.envPath ?? "";
  return `[Unit]
Description=omnislash ${job.job}: ${job.args.slice(1).join(" ")}

[Service]
Type=oneshot
ExecStart=${execStartLine(job.args)}
Environment="HOME=${systemdQuote(home)}"
Environment="PATH=${systemdQuote(envPath)}"
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${unit}
`;
}

/** systemd --user timer matching launchd StartInterval. AccuracySec must beat the 1min default. */
export function renderSystemdUserTimer(job: DaemonJob): string {
  const unit = systemdUserUnit(job.job);
  const sec = job.opts.interval ?? 45;
  return `[Unit]
Description=omnislash ${job.job} every ${sec}s

[Timer]
Unit=${unit}.service
OnBootSec=${sec}s
OnUnitActiveSec=${sec}s
AccuracySec=5s
Persistent=true

[Install]
WantedBy=timers.target
`;
}

function plistPath(home: string, label: string): string {
  return join(home, "Library", "LaunchAgents", `${label}.plist`);
}

export type DaemonSpawn = (cmd: readonly string[]) => { ok: boolean; stdout: string; stderr: string };

export interface DaemonIo {
  home?: string;
  platform?: NodeJS.Platform;
  spawn?: DaemonSpawn;
  mkdirSync?: typeof mkdirSync;
  writeFileSync?: typeof writeFileSync;
  existsSync?: typeof existsSync;
  rmSync?: typeof rmSync;
}

function defaultSpawn(cmd: readonly string[]): { ok: boolean; stdout: string; stderr: string } {
  const proc = Bun.spawnSync([...cmd]);
  return {
    ok: proc.exitCode === 0,
    stdout: new TextDecoder().decode(proc.stdout).trim(),
    stderr: new TextDecoder().decode(proc.stderr).trim(),
  };
}

function jobSchedule(j: DaemonJob): string {
  if (j.opts.interval !== undefined) return `every ${j.opts.interval}s`;
  if (j.opts.calendar) {
    const when = `${String(j.opts.calendar.hour).padStart(2, "0")}:${String(j.opts.calendar.minute).padStart(2, "0")}`;
    if (j.opts.dayOfMonth !== undefined) return `monthly day ${j.opts.dayOfMonth} ${when}`;
    if (j.opts.weekday !== undefined) return `weekly day ${j.opts.weekday} ${when}`;
    return `daily ${when}`;
  }
  return "on-demand";
}

type DaemonCtx = Pick<Ctx, "args" | "mode">;

function resolvedIo(io: DaemonIo) {
  return {
    home: io.home ?? homedir(),
    platform: io.platform ?? process.platform,
    spawn: io.spawn ?? defaultSpawn,
    mkdirSync: io.mkdirSync ?? mkdirSync,
    writeFileSync: io.writeFileSync ?? writeFileSync,
    existsSync: io.existsSync ?? existsSync,
    rmSync: io.rmSync ?? rmSync,
  };
}

function runLaunchd(ctx: DaemonCtx, io: ReturnType<typeof resolvedIo>): void {
  const { home, spawn } = io;
  const jobs = macDaemonJobs(home);
  const logDir = join(home, ".local", "share", "omnislash", "logs");
  const agentsDir = join(home, "Library", "LaunchAgents");
  const sub = ctx.args[0];
  const launchctl = (args: string[]) => spawn(["launchctl", ...args]);


  const removeRetired = (): string[] => {
    const removed: string[] = [];
    for (const job of RETIRED_CLIENT_JOBS) {
      const path = plistPath(home, `com.omnislash.${job}`);
      if (!io.existsSync(path)) continue;
      launchctl(["unload", "-w", path]);
      io.rmSync(path, { force: true });
      removed.push(path);
    }
    return removed;
  };

  if (sub === "install") {
    const retired = removeRetired();
    if (jobs.length) {
      io.mkdirSync(logDir, { recursive: true });
      io.mkdirSync(agentsDir, { recursive: true });
    }
    const summary: Array<{ job: string; plist: string; loaded: boolean; note?: string | undefined }> = [];
    for (const j of jobs) {
      const path = plistPath(home, j.label);
      io.writeFileSync(path, renderPlist(j.label, j.args, j.opts));
      launchctl(["unload", path]);
      const load = launchctl(["load", "-w", path]);
      summary.push({ job: j.job, plist: path, loaded: load.ok, note: load.ok ? undefined : load.stderr });
    }
    if (ctx.mode === "json") {
      print(JSON.stringify({ action: "install", jobs: summary, retired_removed: retired }, null, 2));
    } else {
      for (const path of retired) print(`removed retired agent ${path}`);
      if (jobs.length === 0) {
        print(NO_CLIENT_JOBS);
        return;
      }
      print(`installed ${summary.length} launchd agents:`);
      for (const s of jobs) {
        print(`  ${s.label} → ${s.args.slice(1).join(" ")}`);
      }
      print(`logs: ${logDir}`);
    }
    return;
  }

  if (sub === "uninstall") {
    const retired = removeRetired();
    const summary: Array<{ job: string; plist: string; removed: boolean }> = [];
    for (const j of jobs) {
      const path = plistPath(home, j.label);
      const existed = io.existsSync(path);
      if (existed) {
        launchctl(["unload", "-w", path]);
        io.rmSync(path, { force: true });
      }
      summary.push({ job: j.job, plist: path, removed: existed });
    }
    if (ctx.mode === "json") {
      print(JSON.stringify({ action: "uninstall", jobs: summary, retired_removed: retired }, null, 2));
    } else {
      for (const path of retired) print(`removed retired agent ${path}`);
      const removed = summary.filter((s) => s.removed).length;
      print(`uninstalled ${removed} launchd agents`);
    }
    return;
  }

  const list = spawn(["launchctl", "list"]);
  const loadedLabels = new Set(
    list.ok
      ? list.stdout
          .split("\n")
          .map((l) => l.trim().split(/\s+/).pop() ?? "")
          .filter((l) => l.startsWith("com.omnislash."))
      : [],
  );
  const rows = jobs.map((j) => ({
    job: j.job,
    label: j.label,
    installed: io.existsSync(plistPath(home, j.label)),
    loaded: loadedLabels.has(j.label),
    schedule: jobSchedule(j),
    command: j.args.slice(1).join(" "),
  }));
  const leftover = RETIRED_CLIENT_JOBS.map((job) => plistPath(home, `com.omnislash.${job}`)).filter((p) => io.existsSync(p));
  if (ctx.mode === "json") {
    print(JSON.stringify({ action: "status", jobs: rows, retired_leftover: leftover }, null, 2));
  } else {
    if (rows.length === 0) print(NO_CLIENT_JOBS);
    for (const path of leftover) print(`retired agent still installed: ${path} (ob daemon uninstall removes it)`);
    if (rows.length) print(
      rows
        .map(
          (r) =>
            `${r.label}\t${r.installed ? "installed" : "absent"}\t${r.loaded ? "loaded" : "unloaded"}\t${r.schedule}\t${r.command}`,
        )
        .join("\n"),
    );
  }
}

function runSystemdUser(ctx: DaemonCtx, io: ReturnType<typeof resolvedIo>): void {
  const { home, spawn } = io;
  const jobs = macDaemonJobs(home);
  const unitDir = systemdUserDir(home);
  const sub = ctx.args[0];


  const removeRetired = (): string[] => {
    const removed: string[] = [];
    for (const job of RETIRED_CLIENT_JOBS) {
      const unit = systemdUserUnit(job);
      const servicePath = join(unitDir, `${unit}.service`);
      const timerPath = join(unitDir, `${unit}.timer`);
      if (!io.existsSync(servicePath) && !io.existsSync(timerPath)) continue;
      spawn(["systemctl", "--user", "disable", "--now", `${unit}.timer`]);
      io.rmSync(servicePath, { force: true });
      io.rmSync(timerPath, { force: true });
      removed.push(`${unit}.timer`);
    }
    if (removed.length) spawn(["systemctl", "--user", "daemon-reload"]);
    return removed;
  };

  if (sub === "install") {
    const retired = removeRetired();
    if (jobs.length) io.mkdirSync(unitDir, { recursive: true });
    const summary: Array<{
      job: string;
      unit: string;
      service: string;
      timer: string;
      loaded: boolean;
      note?: string | undefined;
    }> = [];
    for (const j of jobs) {
      const unit = systemdUserUnit(j.job);
      const servicePath = join(unitDir, `${unit}.service`);
      const timerPath = join(unitDir, `${unit}.timer`);
      io.writeFileSync(servicePath, renderSystemdUserService(j));
      io.writeFileSync(timerPath, renderSystemdUserTimer(j));
      spawn(["systemctl", "--user", "daemon-reload"]);
      const enable = spawn(["systemctl", "--user", "enable", "--now", `${unit}.timer`]);
      summary.push({
        job: j.job,
        unit: `${unit}.timer`,
        service: servicePath,
        timer: timerPath,
        loaded: enable.ok,
        note: enable.ok ? undefined : enable.stderr,
      });
    }
    if (ctx.mode === "json") {
      print(JSON.stringify({ action: "install", jobs: summary, retired_removed: retired }, null, 2));
    } else {
      for (const unit of retired) print(`removed retired unit ${unit}`);
      if (jobs.length === 0) {
        print(NO_CLIENT_JOBS);
        return;
      }
      print(`installed ${summary.length} systemd --user units:`);
      for (const s of jobs) {
        print(`  ${systemdUserUnit(s.job)}.timer → ${s.args.slice(1).join(" ")}`);
      }
    }
    return;
  }

  if (sub === "uninstall") {
    const retired = removeRetired();
    const summary: Array<{ job: string; unit: string; service: string; timer: string; removed: boolean }> = [];
    for (const j of jobs) {
      const unit = systemdUserUnit(j.job);
      const servicePath = join(unitDir, `${unit}.service`);
      const timerPath = join(unitDir, `${unit}.timer`);
      const existed = io.existsSync(servicePath) || io.existsSync(timerPath);
      spawn(["systemctl", "--user", "disable", "--now", `${unit}.timer`]);
      io.rmSync(servicePath, { force: true });
      io.rmSync(timerPath, { force: true });
      spawn(["systemctl", "--user", "daemon-reload"]);
      summary.push({ job: j.job, unit: `${unit}.timer`, service: servicePath, timer: timerPath, removed: existed });
    }
    if (ctx.mode === "json") {
      print(JSON.stringify({ action: "uninstall", jobs: summary, retired_removed: retired }, null, 2));
    } else {
      for (const unit of retired) print(`removed retired unit ${unit}`);
      const removed = summary.filter((s) => s.removed).length;
      print(`uninstalled ${removed} systemd --user units`);
    }
    return;
  }

  const rows = jobs.map((j) => {
    const unit = systemdUserUnit(j.job);
    const timerName = `${unit}.timer`;
    const installed =
      io.existsSync(join(unitDir, `${unit}.service`)) && io.existsSync(join(unitDir, timerName));
    const enabled = spawn(["systemctl", "--user", "is-enabled", timerName]);
    return {
      job: j.job,
      label: j.label,
      unit: timerName,
      installed,
      loaded: enabled.ok,
      schedule: jobSchedule(j),
      command: j.args.slice(1).join(" "),
    };
  });
  const leftover = RETIRED_CLIENT_JOBS.map((job) => `${systemdUserUnit(job)}.timer`).filter((t) => io.existsSync(join(unitDir, t)));
  if (ctx.mode === "json") {
    print(JSON.stringify({ action: "status", jobs: rows, retired_leftover: leftover }, null, 2));
  } else {
    if (rows.length === 0) print(NO_CLIENT_JOBS);
    for (const unit of leftover) print(`retired unit still installed: ${unit} (ob daemon uninstall removes it)`);
    if (rows.length) print(
      rows
        .map(
          (r) =>
            `${r.unit}\t${r.installed ? "installed" : "absent"}\t${r.loaded ? "loaded" : "unloaded"}\t${r.schedule}\t${r.command}`,
        )
        .join("\n"),
    );
  }
}

export function cmdDaemon(ctx: DaemonCtx, io: DaemonIo = {}): void {
  const sub = ctx.args[0];
  if (sub !== "install" && sub !== "uninstall" && sub !== "status" && sub !== undefined) {
    throw new UsageError(`unknown daemon subcommand '${sub}' (install|uninstall|status)`);
  }
  const resolved = resolvedIo(io);
  if (resolved.platform === "darwin") {
    runLaunchd(ctx, resolved);
    return;
  }
  if (resolved.platform === "linux") {
    runSystemdUser(ctx, resolved);
    return;
  }
  throw new UsageError(`ob daemon is launchd on macOS or systemd --user on Linux, not ${resolved.platform}`);
}
