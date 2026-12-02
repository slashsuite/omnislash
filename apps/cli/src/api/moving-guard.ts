// A project whose status is `moving` is being copied to another server by `ob project-move`. Every write the
// API takes that names one of its rows (an item, a build row, a ticket, an agent, a lease, a team, a secret) is
// refused with 409 `project_moving`, so nothing written during the copy is left behind on this server. Reads still
// answer. The check reuses the scoped-token guard with a scope of every project that is NOT moving, whose
// membership test throws the refusal for a moving one; the guard's own 404s mean "not a moving project's row"
// here and are ignored, so the scoped 404s stay what a scoped token alone sees.
import type { Store } from "../db/store.ts";
import { listProjects, type Project } from "../project.ts";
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
const PROJECT_ROW_ROUTES = new Set(["items", "agents", "leases", "spinoffs", "teams", "projects", "triage"]);

/** Throws `project_moving` when a non-GET request writes a moving project's rows; anything else passes. */
export async function refuseMovingProjectWrite(
  store: Store,
  method: string,
  segments: readonly string[],
  peek: () => Promise<Record<string, unknown>>,
  byId: boolean,
): Promise<void> {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  if (!PROJECT_ROW_ROUTES.has(segments[0] ?? "")) return;
  const projects = await listProjects(store);
  const moving = new Map(projects.filter((p) => projectStatusOf(p) === "moving").map((p) => [p.id, p]));
  if (moving.size === 0) return;
  const scope = { ids: new NotMoving(projects.filter((p) => !moving.has(p.id)).map((p) => p.id), moving) };
  try {
    const [head, second] = segments;
    // The triage moves name their item in the path; the scoped guard has no case for them (an admin route).
    if (head === "triage" && second !== undefined) await requireItem(store, second, { scope });
    else await guardScopedRequest(store, scope, method, segments, peek, byId);
  } catch (e) {
    if (e instanceof ApiFault && e.code === "project_moving") throw e;
  }
}
