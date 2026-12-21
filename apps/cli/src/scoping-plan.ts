import { and, eq, sql } from "drizzle-orm";
import { planAdd, planList, planSet } from "./commands/plan.ts";
import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { releaseWorkspace } from "./release-intake.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

type Target = { initiative: string; release: string; workspace: "live" | "test" };
export type ScopingInput = Target & {
  kind: string; id?: string; expect?: number; fields: Record<string, string | boolean>;
};
const fieldsByKind = {
  scope: ["scope_state"], requirement: ["priority", "scope", "step"],
  criterion: ["covers"], question: ["blocking", "test"], risk: ["blocking"],
};
const links = { scope: "scope", covers: "requirement", test: "criterion" };
const setup = "Set up a single tracker project for this initiative before editing Scoping.";
const stale = "This record changed. Reload Scoping and try again.";

function read<T>(query: PromiseLike<T[]>, lock: boolean) {
  return lock ? (query as unknown as { for(mode: "update"): Promise<T[]> }).for("update") : query;
}

export async function scopingAccess(s: Store, directory: StaffDirectory, personId: number, target: Target, writing = false) {
  const { initiative, release, workspace } = target;
  const releaseId = initiative + "/" + release;
  const lock = writing && s.kind === "postgres";
  const { initiative: i, initiativeRelease: r, packageSnapshot: p, planningDetail: d, item, project, signinPerson } = s.t;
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
    (await s.q.select({ id: p.id }).from(p).where(eq(p.release_id, releaseId)).limit(1)).length)
    return { error: "Editing requires an active, unfrozen release in Scoping." } as const;
  const owners = await read(s.q.select({ project: item.project_id }).from(d)
    .innerJoin(item, eq(item.id, d.item_id)).where(eq(d.initiative, initiative)), lock);
  const id = owners[0]?.project;
  if (!id || owners.some(x => x.project !== id)) return { error: setup } as const;
  const [owner] = await read(s.q.select().from(project).where(eq(project.id, id)), lock);
  if (!owner) return { error: setup } as const;
  if (owner.status === "moving") return { error: "The tracker project is moving. Editing is paused." } as const;
  return { project: id } as const;
}

export async function saveScoping(db: Store, directory: StaffDirectory, personId: number, data: ScopingInput) {
  const { initiative, release, kind, id, expect, fields } = data;
  const invalid = new UsageError("Invalid Scoping fields.");
  if (Object.keys(data).some(k => !["initiative", "release", "workspace", "kind", "id", "expect", "fields"].includes(k)) ||
    typeof initiative !== "string" || typeof release !== "string" || typeof kind !== "string" ||
    !Object.hasOwn(fieldsByKind, kind) || !fields || typeof fields !== "object" || Array.isArray(fields) ||
    (id === undefined ? kind === "scope" || expect !== undefined || !fields.title :
      typeof id !== "string" || !id || !Number.isSafeInteger(expect) || Number(expect) < 1)) throw invalid;
  const allowed = [...fieldsByKind[kind as keyof typeof fieldsByKind]];
  if (kind !== "scope") allowed.push("title", "owner", "due");
  const patch: Record<string, unknown> = {};
  const clear: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key) || typeof value !== (key === "blocking" ? "boolean" : "string")) throw invalid;
    if (value === "" && ["owner", "due", "step", "test", "scope"].includes(key)) {
      if (id) clear.push(key);
    } else patch[key] = value;
  }
  if (clear.length) patch.clear = clear;
  async function check(s: Store, lock: boolean) {
    const access = await scopingAccess(s, directory, personId, data, lock);
    if (access.error) throw new UsageError(access.error);
    const rows = await planList(s, { initiative, release });
    const row = rows.find(x => x.id === id);
    if (id && (!row || row.kind !== kind || row.revision !== expect)) throw new UsageError(stale);
    const previous: Record<string, string | null | undefined> = { scope: row?.scope_key, covers: row?.covers, test: row?.test_key };
    for (const [field, target] of Object.entries(links)) {
      const link = clear.includes(field) ? null : patch[field] ?? previous[field];
      if (link != null && !rows.some(x => x.key === link && x.kind === target))
        throw new UsageError("Choose a linked record from this release.");
    }
    return access.project;
  }
  const project = await check(db, false);
  async function recheck(s: Store) {
    if (await check(s, true) !== project) throw new UsageError(stale);
  }
  return jasperWrite(db, { directory }, { personId }, {
    name: id ? "plan.set" : "plan.add", target: `planning:${initiative}/${release}:${id ?? kind}`,
    texts: patch, checkScreening: recheck,
  }, async s => {
    await recheck(s);
    const row = id ? await planSet(s, id, { ...patch, expect }) :
      await planAdd(s, { ...patch, kind, initiative, release, project });
    return { id: row.id, revision: row.revision };
  });
}
