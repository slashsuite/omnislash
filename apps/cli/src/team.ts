// OB-2255: teams (`ob t3 team`). A team is a named set of one or more projects with one architect thread, and
// optionally a sentinel and a muse. It replaces OB-2245's project groups and the per-project thread that came before teams.
//
// The data is migration 0046's, unchanged (the DB is additive-only): `project_group` holds the teams and
// `project.group_name` the membership, exported by both schemas under team names (`team`, `project.team_name`).
// A team's roles work in role runs; the agent row `<role>-<team>` (`architect-acme`, `sentinel-slash`), launcher
// `t3`, points at the open run's thread in `session_id`.
//
// Routing: a project's readying note goes to its team's sentinel, bound or not (`teamHandoffTarget`, OS-181); the
// delivery starts a sentinel run when the team has none, and a start that fails holds the note. It never falls back to
// the architect. A project in no team gets no note. A row a scoped token user dispatched is the exception: its note
// goes straight to the T3 thread that user dispatched it from, never to the team's sentinel, and with no thread
// recorded it fails by name.
import type { Database } from "bun:sqlite";
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { getProject, UnknownTeamError, type Project } from "./project.ts";
import { doneAgent, getAgent } from "../../../platform/cli-coord/src/agent.ts";

/** The group of projects in no team. A leading `_` is outside the team-name grammar, so no team can take it. */
export const OTHER_GROUP = "_other";

/** A row's T3 thread id: only a `t3` row's `session_id` is a thread. Pure. */
export function teamThreadIdOf(row: { session_id: string | null; launcher: string | null } | null): string | null {
  return row && row.launcher === "t3" && row.session_id ? row.session_id : null;
}

export interface Team {
  name: string;
  icon: string | null;
  display_name: string | null;
  created_at: string;
  /** The machines the team's role runs may open on, comma-separated as given; null is any machine. */
  machines: string | null;
}

/** A team's stored machines as a list: empty for any machine. Pure. */
function teamMachinesOf(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
}

/** A machine name as matched: lower case, everything from the first dot dropped (`Air.local` is `air`). Pure. */
export function machineKey(name: string): string {
  return name.trim().toLowerCase().split(".")[0] ?? "";
}

/** Whether a team whose machines are `machines` may run on `host`: any host when the list is empty. Pure. */
export function teamAllowsMachine(machines: readonly string[], host: string): boolean {
  if (machines.length === 0) return true;
  const key = machineKey(host);
  return machines.some((m) => machineKey(m) === key);
}

/** The refusal a role run gets on a machine its team does not run on, or null when the machine is allowed. Pure. */
export function teamMachineRefusal(team: Pick<TeamView, "name" | "machines">, host: string): string | null {
  if (teamAllowsMachine(team.machines, host)) return null;
  return `team ${team.name} runs only on ${team.machines.join(", ")}; this machine is ${host}`;
}

/** The roles, the architect first: it is the one every team has, and the one the owner talks to. */
export const TEAM_ROLES = ["architect", "sentinel", "muse"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/** A role name from a flag or a request, refused by name when it is not one. Pure. */
export function parseTeamRole(raw: string | undefined | null, flag = "--role"): TeamRole {
  if (raw && (TEAM_ROLES as readonly string[]).includes(raw)) return raw as TeamRole;
  throw new UsageError(`${flag} must be one of ${TEAM_ROLES.join("|")}${raw ? ` (got '${raw}')` : ""}`);
}

/** The agent row a team's role thread is recorded on: `<role>-<team>`. Pure. */
export function teamRoleAgentId(team: string, role: TeamRole): string {
  return `${role}-${team}`;
}

/** Whether an agent row id is a team role's (`architect-*`, `sentinel-*`, `muse-*`), never a builder's. Pure. */
export function isTeamRoleAgent(id: string): boolean {
  return /^(architect|sentinel|muse)-./.test(id);
}

/** The role of a team role agent id (`sentinel-slash` is `sentinel`), or null for any other id. Pure. */
export function teamRoleOf(id: string): TeamRole | null {
  const m = /^(architect|sentinel|muse)-./.exec(id);
  return m ? (m[1] as TeamRole) : null;
}

/** A team name: lowercase letters, digits and hyphens, starting with a letter or digit, at most 40. */
function teamNameProblem(name: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) {
    return `team name '${name}' must be lowercase letters, digits and hyphens (at most 40, starting with a letter or digit)`;
  }
  return null;
}

/** A team's label: `<icon> <display name or name>`. Pure. */
export function teamLabel(team: Pick<Team, "name" | "icon" | "display_name">): string {
  const icon = team.icon?.trim();
  const name = team.display_name?.trim() || team.name;
  return `${icon ? `${icon} ` : ""}${name}`;
}

/** The thread title for a team role: `<icon> <display name or name> · <role>`. Pure. */
export function teamThreadTitle(team: Pick<Team, "name" | "icon" | "display_name">, role: TeamRole): string {
  return `${teamLabel(team)} · ${role}`;
}

export async function getTeam(db: Database | Store, name: string): Promise<Team | null> {
  const s = asStore(db);
  const rows = (await s.q.select().from(s.t.team).where(eq(s.t.team.name, name)).limit(1)) as Team[];
  return rows[0] ?? null;
}

export async function listTeams(db: Database | Store): Promise<Team[]> {
  const s = asStore(db);
  return (await s.q.select().from(s.t.team).orderBy(asc(s.t.team.name))) as Team[];
}

/** The team's member projects, by id. */
async function teamMembers(db: Database | Store, name: string): Promise<Project[]> {
  const s = asStore(db);
  return (await s.q.select().from(s.t.project).where(eq(s.t.project.team_name, name)).orderBy(asc(s.t.project.id))) as Project[];
}

/** One bound thread of a team: its role and thread id. */
export interface TeamThread {
  role: TeamRole;
  agent_id: string;
  thread_id: string;
}

/** The team's bound threads, in role order. A row with no t3 thread id is not bound. */
async function teamThreads(db: Database | Store, name: string): Promise<TeamThread[]> {
  const out: TeamThread[] = [];
  for (const role of TEAM_ROLES) {
    const id = teamRoleAgentId(name, role);
    const threadId = teamThreadIdOf(await getAgent(db, id));
    if (threadId) out.push({ role, agent_id: id, thread_id: threadId });
  }
  return out;
}

/** What `ob t3 team list|show` print, and the API returns: the team, its member ids and its bound threads. */
export interface TeamView extends Omit<Team, "machines"> {
  /** The machines its role runs may open on; empty for any machine. */
  machines: string[];
  members: string[];
  threads: TeamThread[];
}

export async function teamView(db: Database | Store, team: Team): Promise<TeamView> {
  return {
    ...team,
    machines: teamMachinesOf(team.machines),
    members: (await teamMembers(db, team.name)).map((p) => p.id),
    threads: await teamThreads(db, team.name),
  };
}

export async function listTeamViews(db: Database | Store): Promise<TeamView[]> {
  const out: TeamView[] = [];
  for (const t of await listTeams(db)) out.push(await teamView(db, t));
  return out;
}

/** `--icon` / `--display-name` for a team, trimmed; '' clears on edit. Same caps as a project's (OB-2116). */
export function parseTeamLabel(flag: "icon" | "display-name", value: string): string {
  const v = value.trim();
  const max = flag === "icon" ? 16 : 40;
  const len = flag === "icon" ? v.length : Array.from(v).length;
  if (len > max) throw new UsageError(`--${flag} must be at most ${max} ${flag === "icon" ? "UTF-16 code units" : "characters"} (got ${len})`);
  return v;
}

/** `--projects a,b` as a list of project names, refusing an empty one. Pure. */
export function parseProjectList(raw: string): string[] {
  const out = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (out.length === 0) throw new UsageError("--projects needs at least one project (a,b)");
  return out;
}

/**
 * Put projects into a team, in the caller's transaction. Each must exist; a project already in ANOTHER team is
 * refused by name (leave it first), and one already in this team is a no-op. Refuses before writing anything.
 */
async function joinIn(s: Store, team: string, projects: string[]): Promise<string[]> {
  const found: Project[] = [];
  for (const name of projects) {
    const p = await getProject(s, name);
    if (!p) throw new AppError(`no project '${name}' (see \`ob project list\`)`);
    if (p.team_name && p.team_name !== team) {
      throw new AppError(`project '${p.id}' is already in team '${p.team_name}'; a project is in one team at most (\`ob t3 team leave ${p.id}\` first)`);
    }
    found.push(p);
  }
  const ids = [...new Set(found.map((p) => p.id))];
  if (ids.length > 0) await s.q.update(s.t.project).set({ team_name: team }).where(inArray(s.t.project.id, ids));
  return ids;
}

/**
 * Add a team, with its first projects. A name already taken is answered with that team when the asked-for
 * icon and display name agree with it (an idempotent re-add, which still joins `projects`), and refused naming
 * `ob t3 team edit` when they differ.
 */
export async function addTeam(
  db: Database | Store,
  input: { name: string; icon?: string | null; display_name?: string | null; projects?: string[] },
): Promise<Team> {
  const problem = teamNameProblem(input.name);
  if (problem) throw new UsageError(problem);
  return asStore(db).txn("add the team", async (s) => {
    const existing = await getTeam(s, input.name);
    if (existing) {
      const differs =
        (input.icon && input.icon !== existing.icon) || (input.display_name && input.display_name !== existing.display_name);
      if (differs) {
        throw new AppError(`team '${input.name}' already exists; change it with: ob t3 team edit ${input.name} [--icon <emoji>] [--display-name <text>]`);
      }
    } else {
      await s.q.insert(s.t.team).values({
        name: input.name,
        icon: input.icon || null,
        display_name: input.display_name || null,
        created_at: nowIso(),
      });
    }
    if (input.projects?.length) await joinIn(s, input.name, input.projects);
    return (await getTeam(s, input.name))!;
  });
}

/** Edit a team's icon, display name ('' clears) or machines (an empty list clears: any machine). Null when there is no such team. */
export async function editTeam(
  db: Database | Store,
  name: string,
  patch: { icon?: string; display_name?: string; machines?: string[] },
): Promise<Team | null> {
  if (patch.icon === undefined && patch.display_name === undefined && patch.machines === undefined) {
    throw new UsageError("team edit needs at least one of --icon <emoji>, --display-name <text> or --machines <a,b>");
  }
  return asStore(db).txn("edit the team", async (s) => {
    if (!(await getTeam(s, name))) return null;
    const set: { icon?: string | null; display_name?: string | null; machines?: string | null } = {};
    if (patch.icon !== undefined) set.icon = patch.icon || null;
    if (patch.display_name !== undefined) set.display_name = patch.display_name || null;
    if (patch.machines !== undefined) set.machines = teamMachinesOf(patch.machines.join(",")).join(",") || null;
    await s.q.update(s.t.team).set(set).where(eq(s.t.team.name, name));
    return (await getTeam(s, name))!;
  });
}

/** Put projects into a team (`team join`). An unknown team throws `UnknownTeamError`; see `joinIn` for the rest. */
export async function joinTeam(db: Database | Store, name: string, projects: string[]): Promise<{ team: Team; joined: string[] }> {
  if (projects.length === 0) throw new UsageError("team join needs at least one <project>");
  return asStore(db).txn("join the team", async (s) => {
    const team = await getTeam(s, name);
    if (!team) throw new UnknownTeamError(name);
    return { team, joined: await joinIn(s, name, projects) };
  });
}

/**
 * Move one project into a team (`team move`), out of whatever team it was in, in one transaction. An unknown team
 * throws `UnknownTeamError`; a project already in the team is a no-op.
 */
export async function moveProject(db: Database | Store, project: string, name: string): Promise<{ team: Team; project: string; from: string | null }> {
  if (!project?.trim()) throw new UsageError("team move needs a <project>");
  return asStore(db).txn("move the project", async (s) => {
    const team = await getTeam(s, name);
    if (!team) throw new UnknownTeamError(name);
    const p = await getProject(s, project.trim());
    if (!p) throw new AppError(`no project '${project}' (see \`ob project list\`)`);
    if (p.team_name !== name) await s.q.update(s.t.project).set({ team_name: name }).where(eq(s.t.project.id, p.id));
    return { team, project: p.id, from: p.team_name };
  });
}

/**
 * `team leave`: always refused, since a project always belongs to a team. Each project must exist; the refusal names
 * `ob t3 team move`. Nothing is written.
 */
export async function leaveTeam(db: Database | Store, projects: string[]): Promise<never> {
  if (projects.length === 0) throw new UsageError("team leave needs at least one <project>");
  const store = asStore(db);
  const found: Project[] = [];
  for (const name of projects) {
    const p = await getProject(store, name);
    if (!p) throw new AppError(`no project '${name}' (see \`ob project list\`)`);
    found.push(p);
  }
  const p = found[0]!;
  throw new AppError(
    `a project always belongs to a team, so it cannot leave ${p.team_name ? `team '${p.team_name}'` : "its team"}; move it to another: ob t3 team move ${p.id} <team>`,
  );
}

export const trackerNames = { "jasper-live": "Projects (Live)", "jasper-test": "Projects (Test)" };

export function isScopingTracker(p: {
  id: string; name: string; display_name: string | null; kind: string; status: string;
  team_name: string | null; key: string | null; git_remote: string | null;
}) {
  return (p.id === "jasper-live" || p.id === "jasper-test") && p.name === p.id &&
    p.display_name === trackerNames[p.id] && p.kind === "side" && p.status === "active" &&
    p.team_name === null && p.key === null && p.git_remote === null;
}

/** The active projects (not archived; paused and moving count) that are in no team, by id. */
export async function projectsInNoTeam(db: Database | Store): Promise<string[]> {
  const s = asStore(db);
  const rows = await s.q
    .select()
    .from(s.t.project)
    .where(and(isNull(s.t.project.team_name), ne(s.t.project.status, "archived")))
    .orderBy(asc(s.t.project.id));
  return rows.filter(r => !isScopingTracker(r)).map(r => r.id);
}

export type RemoveTeamResult =
  | { removed: false; reason: "unknown" }
  | { removed: false; reason: "in_use"; members: string[]; threads: string[] }
  | { removed: true; team: Team; members: string[]; threads: string[] };

/**
 * Remove a team. Refused while it has members, `force` or not (a project always belongs to a team), and while it has
 * role rows unless `force`, which clears the `<role>-<team>` agent rows. The caller unpins the threads it read first.
 */
export async function removeTeam(db: Database | Store, name: string, opts: { force?: boolean } = {}): Promise<RemoveTeamResult> {
  return asStore(db).txn("remove the team", async (s) => {
    const team = await getTeam(s, name);
    if (!team) return { removed: false, reason: "unknown" } as const;
    const members = (await teamMembers(s, name)).map((p) => p.id);
    const ids = TEAM_ROLES.map((r) => teamRoleAgentId(name, r));
    const threads = ((await s.q.select({ id: s.t.agent.id }).from(s.t.agent).where(inArray(s.t.agent.id, ids))) as Array<{ id: string }>).map(
      (r) => r.id,
    );
    if (members.length > 0 || (threads.length > 0 && !opts.force)) {
      return { removed: false, reason: "in_use", members, threads } as const;
    }
    for (const id of threads) await doneAgent(s, id);
    await s.q.delete(s.t.team).where(eq(s.t.team.name, name));
    return { removed: true, team, members, threads } as const;
  });
}

/** The refusal `team rm` gives while the team is in use. */
export function teamInUseRefusal(name: string, members: string[], threads: string[]): string {
  const parts: string[] = [];
  if (members.length > 0) parts.push(`members ${members.join(", ")}`);
  if (threads.length > 0) parts.push(`threads ${threads.join(", ")}`);
  const moves = members.length > 0 ? `move each project to another team (\`ob t3 team move <project> <team>\`)` : "";
  const ends = threads.length > 0 ? `end each role (\`ob role end ${name} <role>\`)${members.length > 0 ? "" : ", or re-run with --force"}` : "";
  return `team '${name}' still has ${parts.join(" and ")}; ${[moves, ends].filter(Boolean).join(" and ")}`;
}

// --- handoff routing -------------------------------------------------------------------------------------

/** Where a handoff note goes: a team role's agent row, and the label its "no thread" skip says. */
interface HandoffTarget {
  agentId: string;
  /** `<team> sentinel`. */
  label: string;
  /** The team, for the command a skip names. */
  team: string;
}

/** What `teamHandoffTarget` answers for the team: a thread's row, or why there is none (a named skip or a failed read). */
export type TeamRoute =
  | { kind: "team"; target: HandoffTarget }
  | { kind: "skip"; reason: string }
  | { kind: "failed"; reason: string };

/** A team route, or the T3 thread a scoped user dispatched the row from (`label` names whose it is). */
export type HandoffRoute = TeamRoute | { kind: "thread"; threadId: string; label: string };

/** Who dispatched a row: the scoped token user (null for the owner) and the T3 thread they dispatched it from. */
export interface HandoffDispatch {
  by: string | null;
  threadId: string | null;
}

interface TeamHandoffInput {
  /** The ticket's project (id or name), null when the ticket names no item or the item has no project. */
  projectOf: () => Promise<string | null>;
  /** The project's team name, or null (also null for an unknown project). */
  teamOf: (project: string) => Promise<string | null>;
  ticket: string;
}

/** The one line a project in no team prints at its handoff (OB-2255). Pure. */
function noTeamLine(project: string): string {
  return `${project} is in no team: ob t3 team join <team> ${project}, then ob role start <team> architect`;
}

/**
 * Where a row's readying note goes (OB-2255), and where `ob close` looks for a held one: the ticket's project's
 * team's sentinel, always (OS-181). The route reads no liveness: the delivery (`deliverToRole` -> `startRoleRun`)
 * reuses a live run, replaces a dead one, or starts one, and a start that fails holds the note. A ticket with
 * no project, or a project in no team, is a named skip (no note). A read that FAILS is a failed route, so it is never
 * mistaken for "no team".
 *
 * With `dispatch` given and a scoped user as its `by`, the team is not read: the note goes to the thread that user
 * dispatched from (a `thread` route), or, with no thread recorded, fails as "no dispatcher thread". An owner row
 * (`by` null) routes to the team as above.
 */
export async function teamHandoffTarget(input: TeamHandoffInput & { dispatch: HandoffDispatch }): Promise<HandoffRoute>;
export async function teamHandoffTarget(input: TeamHandoffInput): Promise<TeamRoute>;
export async function teamHandoffTarget(input: TeamHandoffInput & { dispatch?: HandoffDispatch }): Promise<HandoffRoute> {
  const by = input.dispatch?.by?.trim();
  if (by) {
    const threadId = input.dispatch?.threadId?.trim();
    if (!threadId) return { kind: "failed", reason: "no dispatcher thread" };
    return { kind: "thread", threadId, label: `${by}'s thread` };
  }
  let project: string | null;
  try {
    project = await input.projectOf();
  } catch (err) {
    return { kind: "failed", reason: `could not read ${input.ticket}'s project: ${(err as Error).message}` };
  }
  if (!project) return { kind: "skip", reason: `${input.ticket} has no project, so there is no team thread to tell` };
  let team: string | null;
  try {
    team = await input.teamOf(project);
  } catch (err) {
    return { kind: "failed", reason: `could not read ${project}'s team: ${(err as Error).message}` };
  }
  if (!team) return { kind: "skip", reason: noTeamLine(project) };
  return { kind: "team", target: { agentId: teamRoleAgentId(team, "sentinel"), label: `${team} sentinel`, team } };
}

/** The store-backed `teamOf`: the project's team, looked up by id or name. */
export function storeTeamOf(db: Database | Store): (project: string) => Promise<string | null> {
  return async (project) => (await getProject(db, project))?.team_name ?? null;
}

/** The `teamOf` over a project list already read (the API client's `GET /projects`). Pure. */
export function teamOfIn(projects: Array<Pick<Project, "id" | "name"> & { team_name?: string | null }>): (project: string) => Promise<string | null> {
  return async (project) => projects.find((p) => p.id === project || p.name === project)?.team_name ?? null;
}

// --- the --team filters ----------------------------------------------------------------------------------

/**
 * The member projects of `team` out of a project list, refusing an unknown team by name. `teams` is the list of
 * known team names. One helper for `ob list --team`, `spinoff list --team` and `spinoff gateable --team`, local
 * and over the API. Pure.
 */
export function teamMembersIn<P extends Pick<Project, "id" | "name"> & { team_name?: string | null }>(
  team: string,
  teams: readonly string[],
  projects: P[],
): P[] {
  if (!teams.includes(team)) throw new UnknownTeamError(team);
  return projects.filter((p) => p.team_name === team);
}
