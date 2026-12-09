// `ob t3 team …` and `ob t3 architect|sentinel|muse …`. A team is one or more projects whose roles run as
// role runs (see ../team.ts and ./role.ts). One procedure serves the store and the API client: each passes a
// `TeamBackend`, and the T3 half (unpin) runs here, where T3 is. `ob t3 <role>` is kept as a deprecated alias of
// `ob role start`, and with `--thread` adopts that thread as the role's open run.
import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import type { Flags } from "../ctx.ts";
import { AppError, UsageError } from "../errors.ts";
import { print, warn, type Mode } from "../output.ts";
import type { Project } from "../project.ts";
import { shellWords } from "../remote.ts";
import { T3_BIN_ENV } from "../t3/client.ts";
import { homeTeamOf } from "../dev-folders.ts";
import { writeTeamHome } from "../team-home.ts";
import { parseMachineList, parseProjectList, parseTeamLabel, TEAM_ROLES, teamLabel, teamRoleAgentId, type Team, type TeamRole, type TeamView } from "../team.ts";
import { unpinTeamThreads } from "../team-thread.ts";
import { t3ProjectFor, t3Seam, type AgentRegistry, type T3Seam } from "../t3/dispatch.ts";
import { adoptRoleRun, endOpenRoleRun, renderStart, startRoleRun, type RoleBackend, type RoleStartOutcome } from "./role.ts";

const TEAM_SUBCOMMANDS = "add|edit|join|leave|list|show|home|rm";

/** Where a team's data lives: the store on this machine, or the API. The T3 half is the caller's. */
export interface TeamBackend {
  list(): Promise<TeamView[]>;
  /** The team, or null when there is no such team. */
  show(name: string): Promise<TeamView | null>;
  add(input: { name: string; icon?: string; display_name?: string; projects?: string[] }): Promise<TeamView>;
  /** Null when there is no such team. */
  edit(name: string, patch: { icon?: string; display_name?: string; machines?: string[] }): Promise<TeamView | null>;
  join(name: string, projects: string[]): Promise<{ team: TeamView; joined: string[] }>;
  leave(projects: string[]): Promise<Array<{ project: string; team: string | null }>>;
  remove(name: string, force: boolean): Promise<{ team: Team; members: string[]; threads: string[] }>;
  /** Drop an agent row; false when there was none. */
  dropRow(agentId: string): Promise<boolean>;
  registry: AgentRegistry;
  /** The repo checkout the cwd belongs to (a `wt` worktree resolves to its repo). */
  cwdRepo(): Promise<string>;
  /** The team's home repo on this machine (see ../team-home.ts), or null when it has none. */
  homeOf(team: string): string | null;
  /** The `repo_checkouts` map: project id to its checkout on this machine. */
  checkouts(): Promise<Record<string, string>>;
  projects(): Promise<Project[]>;
}

export interface TeamRunCtx {
  mode: Mode;
  flags: Flags;
  /** The arguments after `t3`: `["team", "add", "x"]`, `["architect", "slash"]`. */
  args: string[];
  exit?: number | undefined;
}

/** Every flag an `ob t3` subcommand reads (OB-2255): anything else is refused by name, before any change. */
export function t3SubcommandReads(args: readonly string[]): string[] {
  const sub = args[0] ?? "doctor";
  switch (sub) {
    case "login":
      return ["base-url", "access", "ttl"];
    case "doctor":
    case "status":
      return ["base-url"];
    case "tree":
      return ["base-url", "subagents"];
    case "projects":
    case "open":
      return ["base-url"];
    case "broadcast":
      return ["message-file", "dry-run"];
    case "settle-sweep":
    case "night":
      return ["dry-run"];
    case "architect":
      return ["thread"];
    case "sentinel":
    case "muse":
      return ["thread", "remove"];
    case "team": {
      const t = args[1] ?? "list";
      if (t === "add") return ["icon", "display-name", "projects"];
      if (t === "edit") return ["icon", "display-name", "machines"];
      if (t === "rm") return ["force"];
      return [];
    }
    default:
      return [];
  }
}

/** A team's machines as printed: the list, or `any` when it has none. Pure. */
function machinesLabel(machines: readonly string[]): string {
  return machines.length > 0 ? machines.join(",") : "any";
}

/** One tab-separated line per team: name, icon, display name, member ids, role threads as `role=thread`, machines (empty for
 * any, so a line for a team with none reads as it did before the column). Pure. */
function renderTeamList(teams: TeamView[]): string {
  return teams
    .map((t) =>
      [
        t.name,
        t.icon ?? "",
        t.display_name ?? "",
        t.members.join(",") || "-",
        t.threads.map((x) => `${x.role}=${x.thread_id}`).join(",") || "-",
        t.machines.join(","),
      ].join("\t"),
    )
    .join("\n");
}

/** `ob t3 team show`: the team, its members and each role's thread (pinned), or `none` with the command that adds it. Pure. */
function renderTeamShow(t: TeamView): string {
  const lines = [
    `team:      ${t.icon ? `${t.icon} ` : ""}${t.display_name ?? t.name} (${t.name})`,
    `members:   ${t.members.length > 0 ? t.members.join(", ") : "(none)"}`,
    `machines:  ${machinesLabel(t.machines)}`,
  ];
  for (const role of TEAM_ROLES) {
    const x = t.threads.find((y) => y.role === role);
    lines.push(`${`${role}:`.padEnd(11)}${x ? `${x.thread_id} (${x.agent_id}), pinned` : `none, add with \`ob t3 ${role} ${t.name}\``}`);
  }
  return lines.join("\n");
}

function labelFlags(flags: Flags): { icon?: string; display_name?: string } {
  return {
    ...(flags.icon !== undefined ? { icon: parseTeamLabel("icon", flags.icon) } : {}),
    ...(flags["display-name"] !== undefined ? { display_name: parseTeamLabel("display-name", flags["display-name"]) } : {}),
  };
}

/**
 * The checkout a directory sits in (`git rev-parse --show-toplevel`), so `ob t3 architect` run from a subdirectory
 * of a checkout takes that checkout. A directory outside any checkout is returned as it is, for the resolver to name.
 */
export function checkoutOf(dir: string): string {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const top = r.status === 0 ? r.stdout.trim() : "";
  return top || dir;
}

function warnLine(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** The ob project a checkout belongs to: by id or name equal to its directory name, else by its git remote. Pure. */
function projectOfRepo(projects: readonly Project[], repoPath: string): Project | null {
  const slug = basename(repoPath.replace(/\/+$/, ""));
  return (
    projects.find((p) => p.id === slug) ??
    projects.find((p) => p.name === slug) ??
    projects.find((p) => !!p.git_remote && new RegExp(`[/:]${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.git)?$`).test(p.git_remote)) ??
    null
  );
}

async function requireTeam(backend: TeamBackend, name: string): Promise<TeamView> {
  const t = await backend.show(name);
  if (!t) throw new AppError(`no team '${name}' (see \`ob t3 team list\`, or add it with \`ob t3 team add ${name}\`)`);
  return t;
}

/**
 * `ob t3 team home <team>`: make or update the team's home repo and register it as a T3 project. Each step is skipped
 * when it is already done, so a second run changes nothing.
 */
async function runTeamHome(ctx: TeamRunCtx, backend: TeamBackend, name: string): Promise<void> {
  const team = await requireTeam(backend, name);
  const { path, changed } = writeTeamHome(team, await backend.checkouts());
  const seam = await t3Seam();
  let project = t3ProjectFor(await seam.projects(), path);
  const registered = project !== null;
  if (!project) {
    const add = [process.env[T3_BIN_ENV] ?? "t3", "project", "add", "--title", teamLabel(team), path];
    const r = spawnSync(add[0]!, add.slice(1), { encoding: "utf8" });
    project = t3ProjectFor(await seam.projects(), path);
    if (!project) {
      const why = r.error?.message ?? (r.stderr.trim() || r.stdout.trim() || `exit ${r.status}`);
      throw new AppError(`${path} is ready, but T3 has no project for it (${why}); run \`${shellWords(add)}\``);
    }
  }
  if (ctx.mode === "json") print(JSON.stringify({ team: team.name, path, project_id: project.id, changed: changed || !registered }, null, 2));
  else print(path);
}

/** `ob t3 team <sub>`. */
export async function runTeam(ctx: TeamRunCtx, backend: TeamBackend): Promise<void> {
  const sub = ctx.args[1] ?? "list";
  const name = ctx.args[2];
  const emitTeam = (t: { name: string }) => {
    if (ctx.mode === "json") print(JSON.stringify(t, null, 2));
    else print(t.name);
  };
  if (sub === "add") {
    if (!name) throw new UsageError("t3 team add requires a <name>");
    const projects = ctx.flags.projects !== undefined ? parseProjectList(ctx.flags.projects) : undefined;
    emitTeam(await backend.add({ name, ...labelFlags(ctx.flags), ...(projects ? { projects } : {}) }));
    return;
  }
  if (sub === "edit") {
    if (!name) throw new UsageError("t3 team edit requires a <name>");
    const machines = ctx.flags.machines;
    const t = await backend.edit(name, { ...labelFlags(ctx.flags), ...(machines !== undefined ? { machines: parseMachineList(machines) } : {}) });
    if (!t) throw new AppError(`no team '${name}'`);
    emitTeam(t);
    return;
  }
  if (sub === "join") {
    const projects = ctx.args.slice(3);
    if (!name || projects.length === 0) throw new UsageError("t3 team join requires <team> <project>...");
    const res = await backend.join(name, projects);
    if (ctx.mode === "json") print(JSON.stringify(res, null, 2));
    else if (ctx.mode === "quiet") print(res.joined.join("\n"));
    else print(`${res.team.name}: ${res.joined.join(", ")} joined; members now ${res.team.members.join(", ")}`);
    return;
  }
  if (sub === "leave") {
    const projects = ctx.args.slice(2);
    if (projects.length === 0) throw new UsageError("t3 team leave requires <project>...");
    const left = await backend.leave(projects);
    if (ctx.mode === "json") print(JSON.stringify({ left }, null, 2));
    else if (ctx.mode === "quiet") print(left.map((l) => l.project).join("\n"));
    else print(left.map((l) => (l.team ? `${l.project}: left team ${l.team}` : `${l.project}: was in no team`)).join("\n"));
    return;
  }
  if (sub === "list") {
    const teams = await backend.list();
    if (ctx.mode === "json") print(JSON.stringify(teams, null, 2));
    else if (ctx.mode === "quiet") print(teams.map((t) => t.name).join("\n"));
    else print(renderTeamList(teams));
    return;
  }
  if (sub === "show") {
    if (!name) throw new UsageError("t3 team show requires a <name>");
    const t = await requireTeam(backend, name);
    if (ctx.mode === "json") print(JSON.stringify(t, null, 2));
    else if (ctx.mode === "quiet") print(t.members.join("\n"));
    else print(renderTeamShow(t));
    return;
  }
  if (sub === "home") {
    if (!name) throw new UsageError("t3 team home requires a <team>");
    await runTeamHome(ctx, backend, name);
    return;
  }
  if (sub === "rm") {
    if (!name) throw new UsageError("t3 team rm requires a <name>");
    const force = ctx.flags.force === true;
    // Read the bound threads first, so the ones the removal lets go of are unpinned after it.
    const bound = force ? ((await backend.show(name))?.threads.map((t) => t.thread_id) ?? []) : [];
    const res = await backend.remove(name, force);
    await unpinTeamThreads(bound, warnLine);
    emitTeam(res.team);
    return;
  }
  throw new UsageError(`unknown t3 team subcommand '${sub}' (${TEAM_SUBCOMMANDS})`);
}

/** Take back the team write `ob t3 architect` made for a project in no team: leave the team it joined, or remove the one it made. */
async function undoTeamWrite(team: string, undo: () => Promise<unknown>): Promise<void> {
  try {
    await undo();
  } catch (err) {
    warnLine(`could not take back the team write for '${team}': ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The one line `ob t3 <role>` prints on stderr: it is an alias of `ob role start` now. Pure. */
function roleAliasDeprecation(role: TeamRole, team: string | undefined): string {
  const t = team ?? "<team>";
  return `ob: \`ob t3 ${role}\` is deprecated; use \`ob role start ${t} ${role}\` (and \`ob role end ${t} ${role}\` in place of --remove)`;
}

/**
 * `ob t3 architect [<team>] [--thread <id>]` and `ob t3 sentinel|muse <team> [--thread <id>] | --remove`: deprecated
 * aliases of the role run commands. With no flag it starts (or reuses) the role's run, as `ob role start` does; with
 * `--thread` it adopts that live thread as the role's open run; `--remove` ends the open run, as `ob role end` does.
 *
 * With no team (architect only), the team is the one whose home holds the cwd, else the cwd's project's; a project in no team gets a team of one named
 * by its id, with its icon and display name, and the command says so on stdout.
 */
export async function runRole(ctx: TeamRunCtx, backend: TeamBackend, role: TeamRole, roles: RoleBackend, seam?: T3Seam): Promise<void> {
  const teamArg = ctx.args[1];
  const thread = ctx.flags.thread;
  if (role !== "architect" && !teamArg) throw new UsageError(`t3 ${role} requires a <team>`);
  if (ctx.args.length > 2) throw new UsageError(`t3 ${role} takes one <team>, got: ${ctx.args.slice(1).join(" ")}`);
  if (thread !== undefined && (typeof thread !== "string" || !thread.trim())) throw new UsageError("--thread needs a thread id");
  warnLine(roleAliasDeprecation(role, teamArg));
  const lazySeam = async () => seam ?? (await t3Seam());

  if (ctx.flags.remove === true) {
    if (thread) throw new UsageError("--thread and --remove cannot be used together");
    const team = await requireTeam(backend, teamArg!);
    const agentId = teamRoleAgentId(team.name, role);
    const [run] = await roles.open(team.name, role);
    let threadId: string | null;
    let removed: boolean;
    if (run) {
      const ended = await endOpenRoleRun(roles, team.name, role, "manual", lazySeam);
      threadId = ended.thread_id;
      removed = true;
    } else {
      // No open run: a row left from before role runs is dropped and its thread unpinned.
      threadId = team.threads.find((x) => x.role === role)?.thread_id ?? null;
      removed = await backend.dropRow(agentId);
      if (removed && threadId) await unpinTeamThreads([threadId], warnLine, seam);
    }
    if (ctx.mode === "json") print(JSON.stringify({ team: team.name, role, agent_id: agentId, removed, thread_id: threadId }, null, 2));
    else if (ctx.mode !== "quiet") print(removed ? `${team.name} ${role}: removed${run ? ` (run ${run.id} ended)` : ` (${agentId} dropped)`}${threadId ? `, thread ${threadId} unpinned` : ""}` : `${team.name} ${role}: there was none`);
    return;
  }

  let team: TeamView;
  let teamCreated: string | null = null;
  // How to take back the team write made below for a project in no team, should the run then be refused.
  let undoTeam: (() => Promise<unknown>) | null = null;
  const repoPath = teamArg ? "" : await backend.cwdRepo();
  const named = teamArg ?? homeTeamOf(repoPath);
  if (named) {
    team = await requireTeam(backend, named);
  } else {
    const project = projectOfRepo(await backend.projects(), repoPath);
    if (!project) {
      throw new AppError(`no ob project for ${repoPath}, so there is no team to take; name one (\`ob t3 architect <team>\`) or register the project (\`ob project add\`)`);
    }
    if (project.team_name) {
      team = await requireTeam(backend, project.team_name);
    } else {
      // The run needs the team in place, so a project in no team is given one first.
      const join = project.id;
      const existing = await backend.show(join);
      if (existing) {
        team = (await backend.join(existing.name, [join])).team;
        undoTeam = () => backend.leave([join]);
        teamCreated = `${join} was in no team: joined the existing team '${existing.name}'`;
      } else {
        team = await backend.add({
          name: join,
          ...(project.icon ? { icon: project.icon } : {}),
          ...(project.display_name ? { display_name: project.display_name } : {}),
          projects: [join],
        });
        teamCreated = `${join} was in no team: made team '${join}' with it as the only member`;
        undoTeam = () => backend.remove(join, true);
      }
    }
  }

  let outcome: RoleStartOutcome;
  try {
    const s = await lazySeam();
    outcome = thread ? await adoptRoleRun(roles, team.name, role, thread.trim(), s) : await startRoleRun(roles, team.name, role, s);
  } catch (err) {
    // A team this call made or joined is only kept once the run is in place: a refused start leaves the teams as they were.
    if (undoTeam) await undoTeamWrite(team.name, undoTeam);
    throw err;
  }
  if (ctx.mode === "json") print(JSON.stringify({ ...outcome, team_created: teamCreated !== null }, null, 2));
  else if (ctx.mode === "quiet") {
    // stdout stays the one thread id a caller captures; the team line goes to stderr
    if (teamCreated) warnLine(teamCreated);
    print(outcome.thread_id);
  } else print([...(teamCreated ? [teamCreated] : []), renderStart(outcome, ctx.mode)].join("\n"));
  if (outcome.auto_settle_warning) {
    warn(outcome.auto_settle_warning);
    ctx.exit = 1;
  }
}
