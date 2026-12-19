// A project whose status is `moving` is being copied to another server by `ob project-move`. Every write the
// API takes that names one of its rows (an item, a build row, a ticket, an agent, a lease, a team, a secret, a
// roadmap member, a journal entry, a doc, a deploy, a tournament, a scheduled job, an overnight run or decision,
// the decision ending good night records) is refused with 409 `project_moving`, and so is a GitHub sync, so
// nothing written during the copy is left behind on this server. Reads still answer. The writes left open are
// listed in `ob help project-move`: archive reports any row they add as left live. The check reuses the
// scoped-token guard with a scope of every project that is NOT moving, whose
// membership test throws the refusal for a moving one; the guard's own 404s mean "not a moving project's row"
// here and are ignored, so the scoped 404s stay what a scoped token alone sees.
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Store } from "../db/store.ts";
import { listProjects, type Project } from "../project.ts";
import { repoMatcher } from "../project-move.ts";
import { getScheduledJob } from "../scheduled-jobs.ts";
import { projectStatusOf } from "../project-status.ts";
import { ApiFault } from "./fault.ts";
import { requireItem } from "./handlers.ts";
import { guardScopedRequest } from "./scope-guard.ts";

/** The refusal for a write to a moving project. */
function movingFault(p: Pick<Project, "name">): ApiFault {
  return new ApiFault("project_moving", 409, `${p.name} is moving to the team server; writes are paused`);
}

/** Project ids that are in scope, except that asking about a moving one throws its refusal. */
class NotMoving extends Set<string> {
  constructor(
    ids: Iterable<string>,
    private readonly moving: ReadonlyMap<string, Project>,
  ) {
    super(ids);
  }
  override has(id: string): boolean {
    const p = this.moving.get(id);
    if (p) throw movingFault(p);
    return super.has(id);
  }
}

/** The route families whose writes can name a project's row; any other route is let through without a lookup. */
const PROJECT_ROW_ROUTES = new Set(["items", "agents", "leases", "spinoffs", "teams", "projects", "triage", "decisions"]);
/** The families the scoped guard does not cover, resolved to their projects here. */
const OTHER_ROW_ROUTES = new Set(["issues", "today", "log", "plans", "docs", "roadmaps", "deploys", "tournaments", "schedules", "overnight", "night", "sync"]);

/** A write to a moving project itself (edit, rename, delete) is refused, except an edit that only sets its status. */
async function refuseProjectWrite(moving: ReadonlyMap<string, Project>, name: string, third: string | undefined, peek: () => Promise<Record<string, unknown>>): Promise<void> {
  const p = [...moving.values()].find((m) => m.id === name || m.name === name);
  if (!p) return;
  if (third === "edit") {
    const changed = Object.entries(await peek()).filter(([k, v]) => v !== undefined && k !== "actor").map(([k]) => k);
    if (changed.length > 0 && changed.every((k) => k === "status")) return;
  }
  throw movingFault(p);
}

function refuseNamed(moving: ReadonlyMap<string, Project>, name: unknown): void {
  const p = [...moving.values()].find((m) => m.id === name || m.name === name);
  if (p) throw movingFault(p);
}

function refuseTeam(moving: ReadonlyMap<string, Project>, team: string | null | undefined): void {
  const p = team ? [...moving.values()].find((m) => m.team_name === team) : undefined;
  if (p) throw movingFault(p);
}

function refuseRepo(moving: ReadonlyMap<string, Project>, repo: unknown): void {
  for (const p of moving.values()) if (repoMatcher([p])(typeof repo === "string" ? repo : undefined)) throw movingFault(p);
}

/** The writes outside the scoped guard's families that reach a moving project's rows. */
async function refuseOtherWrite(
  store: Store,
  scope: { ids: NotMoving },
  moving: ReadonlyMap<string, Project>,
  segments: readonly string[],
  peek: () => Promise<Record<string, unknown>>,
): Promise<void> {
  const [head, second, third] = segments;
  const project = async () => String((await peek()).project ?? "").trim();
  const item = async (id: unknown) => {
    if (typeof id === "string" && id) await requireItem(store, id, { scope });
  };
  if (head === "issues" && (second === "link" || second === "unlink")) await item((await peek()).item_id);
  else if (head === "today") {
    const body = await peek();
    if (typeof body.id === "string" && body.id) return item(body.id);
    // With no id the request clears every rank, the moving projects' items included.
    const i = store.t.item;
    const ranked = (await store.q
      .select({ project: i.project_id })
      .from(i)
      .where(and(isNotNull(i.today_rank), inArray(i.project_id, [...moving.keys()])))
      .limit(1)) as { project: string }[];
    if (ranked[0]) refuseNamed(moving, ranked[0].project);
  } else if (head === "log") await item((await peek()).item);
  else if (head === "docs" || head === "plans") {
    if (second === undefined) refuseNamed(moving, await project());
    else await item(second);
  } else if (head === "roadmaps" && third === "members") {
    await item(second);
    await item((await peek()).item_id);
  } else if (head === "deploys" && second === undefined) refuseRepo(moving, (await peek()).target);
  else if (head === "tournaments") {
    if (second === undefined) return refuseRepo(moving, (await peek()).repo);
    const id = Number(second);
    if (!Number.isSafeInteger(id)) return;
    const t = store.t.tournament;
    const rows = (await store.q.select({ repo: t.repo }).from(t).where(eq(t.id, id)).limit(1)) as { repo: string }[];
    refuseRepo(moving, rows[0]?.repo);
  } else if (head === "schedules" && second !== "tick") {
    if (second === undefined) return refuseTeam(moving, (await peek()).team as string | undefined);
    if (second === "runs") {
      const id = Number(third);
      if (!Number.isSafeInteger(id)) return;
      const r = store.t.scheduledJobRun;
      const j = store.t.scheduledJob;
      const rows = (await store.q.select({ team: j.team }).from(r).innerJoin(j, eq(j.id, r.job_id)).where(eq(r.id, id)).limit(1)) as { team: string | null }[];
      return refuseTeam(moving, rows[0]?.team);
    }
    refuseTeam(moving, (await getScheduledJob(store, second))?.team);
    refuseTeam(moving, (await peek()).team as string | undefined);
  } else if (head === "overnight") {
    // Each writes the project's run doc or decision items; a backfill with no project edits every project's decisions.
    if (second === "backfill" && (await peek()).dry_run === true) return;
    const name = await project();
    if (second === "backfill" && !name) throw movingFault(moving.values().next().value!);
    refuseNamed(moving, name);
  } else if (head === "night") refuseNamed(moving, await project());
  // A GitHub sync records review comments on every repo of the user's pull requests, the moving projects' included.
  else if (head === "sync") throw movingFault(moving.values().next().value!);
}

/** Throws `project_moving` when a non-GET request writes a moving project's rows; anything else passes. */
export async function refuseMovingProjectWrite(
  store: Store,
  method: string,
  segments: readonly string[],
  peek: () => Promise<Record<string, unknown>>,
  byId: boolean,
): Promise<void> {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const family = segments[0] ?? "";
  if (!PROJECT_ROW_ROUTES.has(family) && !OTHER_ROW_ROUTES.has(family)) return;
  // Kicking a deploy and the scheduler's tick write no moved row, and need no project list.
  if ((family === "deploys" && segments[1] !== undefined) || (family === "schedules" && segments[1] === "tick")) return;
  // Showing a night is a read, and starting the good-night lock writes no moved row.
  if ((family === "overnight" && segments[1] === "show") || (family === "night" && segments[1] !== "end")) return;
  const projects = await listProjects(store);
  const moving = new Map(projects.filter((p) => projectStatusOf(p) === "moving").map((p) => [p.id, p]));
  if (moving.size === 0) return;
  const scope = { ids: new NotMoving(projects.filter((p) => !moving.has(p.id)).map((p) => p.id), moving) };
  try {
    const [head, second, third] = segments;
    // These routes are admin only, so the scoped guard has no case for them.
    if (OTHER_ROW_ROUTES.has(head ?? "")) await refuseOtherWrite(store, scope, moving, segments, peek);
    else if ((head === "triage" || (head === "items" && method === "DELETE")) && second !== undefined) await requireItem(store, second, { scope });
    else if (head === "decisions" && second === "supersede") {
      const body = await peek();
      for (const id of [body.new_id, body.old_id]) if (typeof id === "string") await requireItem(store, id, { scope });
    } else if (head === "projects" && second !== undefined && third !== "secrets") await refuseProjectWrite(moving, second, third, peek);
    else await guardScopedRequest(store, scope, method, segments, peek, byId);
  } catch (e) {
    if (e instanceof ApiFault && e.code === "project_moving") throw e;
  }
}
