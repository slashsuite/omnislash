import { isScopingTracker, trackerNames } from "./team.ts";
import { UsageError } from "./errors.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { and, eq, or, sql } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { releaseWorkspace } from "./release-intake.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

type Target = { initiative: string; release: string; workspace: "live" | "test" };
export type ScopingInput = Target & {
  kind: string; id?: string; expect?: number; resolution?: string; open?: boolean; fields: Record<string, string | boolean>;
};
export class ScopingAccessError extends UsageError {}

export const trackerSetup = "The planning items of this initiative are not in one tracker project. Ask an administrator to correct this.";

function read<T>(query: PromiseLike<T[]>, lock: boolean) {
  return lock ? (query as unknown as { for(mode: "update"): Promise<T[]> }).for("update") : query;
}

export function trackerId(workspace: Target["workspace"]) {
  return workspace === "live" ? "jasper-live" : "jasper-test";
}

// planAdd looks up a project by ID or name. A reserved ID must have no other match.
function trackerMatches(s: Store, id: string, lock: boolean) {
  const p = s.t.project;
  return read(s.q.select().from(p).where(or(eq(p.id, id), eq(p.name, id))), lock);
}

export function ensureTracker(store: Store, workspace: Target["workspace"]) {
  return store.txn("ensure Scoping tracker", async s => {
    const id = trackerId(workspace);
    const { project } = s.t;
    await s.q.insert(project).values({
      id, name: id, display_name: trackerNames[id], kind: "side", created_at: new Date().toISOString(),
    }).onConflictDoNothing();
    const [row, other] = await trackerMatches(s, id, s.kind === "postgres");
    if (!row || other || row.id !== id || !isScopingTracker(row)) throw new ScopingAccessError(trackerSetup);
  });
}

export async function scopingAccess(s: Store, directory: StaffDirectory, personId: number, target: Target, writing = false) {
  const { initiative, release, workspace } = target;
  const releaseId = initiative + "/" + release;
  const lock = writing && s.kind === "postgres";
  const { initiative: i, initiativeRelease: r, planningDetail: d, item, project, signinPerson } = s.t;
  if (lock) {
    // Serialize with staff changes, first plan adds and session subject changes.
    await s.q.select({ staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))` })
      .from(signinPerson).where(eq(signinPerson.id, personId));
    await read(s.q.select().from(signinPerson).where(eq(signinPerson.id, personId)), true);
  }
  const [row] = await read(s.q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state }).from(i)
    .innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId))), lock);
  if (!row || row.smoke !== null || !workspace || await releaseWorkspace(s, initiative, release) !== workspace ||
    await smokeSubject(s, personId) || !(await resolveActor(s, directory, { personId }, { releaseId }))?.roles.includes("pm"))
    return { error: "Only the assigned PM can edit this release." } as const;
  if (row.stage !== 3 || row.state !== "active" ||
    !(await scopingEdit(s, releaseId)).editable)
    return { error: "Editing requires an active, unfrozen release in Scoping." } as const;
  const owners = await read(s.q.select({ project: item.project_id }).from(d)
    .innerJoin(item, eq(item.id, d.item_id)).where(eq(d.initiative, initiative)), lock);
  const id = owners.length ? owners[0]!.project : trackerId(workspace);
  if (!id || owners.some(x => x.project !== id)) return { error: trackerSetup } as const;
  const reserved = Object.hasOwn(trackerNames, id);
  const [owner, other] = reserved ? await trackerMatches(s, id, lock) :
    await read(s.q.select().from(project).where(eq(project.id, id)), lock);
  if (other || (owner ? owner.id !== id : owners.length > 0)) return { error: trackerSetup } as const;
  if (owner?.status === "moving") return { error: "The tracker project is moving. Editing is paused." } as const;
  if (reserved && (id !== trackerId(workspace) || (owner && !isScopingTracker(owner))))
    return { error: trackerSetup } as const;
  return { project: id } as const;
}
