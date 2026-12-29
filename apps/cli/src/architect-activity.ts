import { and, eq, exists, isNull, lt, or, sql } from "drizzle-orm";
import type { Store } from "./db/store.ts";

// PostgreSQL integer is signed int4. Keep both stores in the same range.
const maxRevision = 2_147_483_647;

type Scope = { projectId: string; itemId?: string };
type Hold = { start: string; end: string; exceptions?: readonly Scope[] };

function identifier(value: string) {
  if (typeof value !== "string" || !value || /[\s*?\p{Cc}]/u.test(value) || !value.isWellFormed()) {
    throw new Error("Invalid identifier");
  }
  return value;
}

function teamId(name: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(identifier(name))) throw new Error("Invalid team");
  return name;
}

function utc(value: string) {
  const canonical = typeof value === "string" ? value.replace(/(T\d\d:\d\d:\d\d)Z$/, "$1.000Z") : "";
  const date = new Date(canonical);
  if (!/^\d{4}-/.test(canonical) || !Number.isFinite(date.getTime()) || date.toISOString() !== canonical) throw new Error("Invalid UTC instant");
  return canonical;
}

// Use the same membership predicates at write time and at decision time. Transfers
// need no policy rewrite, and a ticket can never inherit its old project's scope.
function membership({ q, t }: Store, team: string, scope: Scope) {
  const project = identifier(scope.projectId);
  const query = q.select({ id: t.project.id }).from(t.project);
  const belongs = and(eq(t.project.id, project), eq(t.project.team_name, team));
  if (scope.itemId === undefined) return query.where(belongs);
  return query.innerJoin(t.item, eq(t.item.project_id, t.project.id))
    .where(and(belongs, eq(t.item.id, identifier(scope.itemId))));
}

/** Omit a field to preserve it. Only explicit false releases a restart lock. */
export async function updateArchitectPolicy(store: Store, team: string, patch: {
  hold?: Hold | null; restartLocked?: boolean;
}) {
  teamId(team);
  const { hold, restartLocked } = patch;
  if (restartLocked !== undefined && typeof restartLocked !== "boolean") throw new Error("Invalid restart lock");
  const start = hold == null ? null : utc(hold.start);
  const end = hold == null ? null : utc(hold.end);
  if (start && end && start >= end) throw new Error("Invalid hold window");
  const changes = {
    ...(hold !== undefined && { hold_start: start, hold_end: end }),
    ...(restartLocked !== undefined && { restart_locked: Number(restartLocked) }),
  };
  if (!Object.keys(changes).length) throw new Error("Empty policy update");

  await store.txn("update architect policy", async tx => {
    const { q, t } = tx;
    // Take the team's row lock before replacing its exceptions.
    await q.insert(t.architectActivity).values({ team, ...changes })
      .onConflictDoUpdate({ target: t.architectActivity.team, set: changes });
    if (hold === undefined) return;
    await q.delete(t.architectException).where(eq(t.architectException.team, team));
    for (const scope of hold?.exceptions ?? []) {
      if (!(await membership(tx, team, scope)).length) throw new Error("Invalid exception scope");
      await q.insert(t.architectException).values({ team, project_id: scope.projectId, item_id: scope.itemId });
    }
  });
}

export async function automationRestriction(store: Store, team: string, role: string, scope?: Scope, now = new Date()) {
  if (role !== "architect") return null;
  const { q, t } = store;
  const a = t.architectActivity;
  const e = t.architectException;
  // One statement sees the window, membership and exceptions at the same snapshot.
  const [row] = await q.select({
    lock: a.restart_locked, start: a.hold_start, end: a.hold_end, exception: e.team,
  }).from(t.team).leftJoin(a, eq(a.team, t.team.name))
    .leftJoin(e, scope ? and(eq(e.team, a.team), eq(e.project_id, scope.projectId),
      or(isNull(e.item_id), scope.itemId === undefined ? undefined : eq(e.item_id, scope.itemId)),
      exists(membership(store, team, scope))) : sql`false`)
    .where(eq(t.team.name, teamId(team))).limit(1);
  if (!row) throw new Error("Unknown team");
  if (row.lock) return "restart";
  const at = utc(now.toISOString());
  return row.start && row.end && row.start <= at && at < row.end && !row.exception ? "hold" : null;
}

export async function architectActivity({ q, t }: Store, team: string) {
  const a = t.architectActivity;
  const [row] = await q.select({ revision: a.revision, idleRevision: a.idle_revision })
    .from(t.team).leftJoin(a, eq(a.team, t.team.name)).where(eq(t.team.name, teamId(team)));
  if (!row) throw new Error("Unknown team");
  const revision = row.revision ?? 0;
  return { revision, idleRevision: row.idleRevision, idle: row.idleRevision === revision };
}

export async function reportArchitectIdle(store: Store, team: string, observed: number) {
  if (!Number.isSafeInteger(observed) || observed < 0 || observed > maxRevision) throw new Error("Invalid observation");
  return store.txn("report architect idle", async ({ q, t }) => {
    const a = t.architectActivity;
    await q.insert(a).values({ team: teamId(team) }).onConflictDoNothing();
    const updated = await q.update(a).set({ idle_revision: observed })
      .where(and(eq(a.team, team), eq(a.revision, observed))).returning({ revision: a.revision });
    return updated.length ? "accepted" : "conflict";
  });
}

/** The caller supplies eligible work only. Persist it through tx, with no external side effects. */
export function recordArchitectWork(store: Store, team: string, source: string, transition: string,
  persist: (tx: Store) => Promise<void>) {
  return store.txn("record architect work", async tx => {
    const { q, t } = tx;
    const a = t.architectActivity;
    await q.insert(a).values({ team: teamId(team) }).onConflictDoNothing();
    const accepted = await q.insert(t.architectEvent)
      .values({ team, source: identifier(source), transition: identifier(transition) })
      .onConflictDoNothing().returning({ team: t.architectEvent.team });
    if (!accepted.length) return false;
    const advanced = await q.update(a).set({ revision: sql`${a.revision} + 1` })
      .where(and(eq(a.team, team), lt(a.revision, maxRevision))).returning({ revision: a.revision });
    if (!advanced.length) throw new Error("Work revision exhausted");
    await persist(tx);
    return true;
  });
}
