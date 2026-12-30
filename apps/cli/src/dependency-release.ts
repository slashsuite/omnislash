import { isDeepStrictEqual } from "node:util";
import { and, eq, exists, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { FOR_OWNER_TAG, NEEDS_OWNER_TAG } from "../../../platform/cli-coord/src/spinoff-spike.ts";
import { IN_FLIGHT } from "../../../platform/cli-coord/src/spinoff-vocab.ts";
import { automationRestriction, lockArchitectActivity } from "./architect-activity.ts";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { recordArchitectMessage } from "./inbox.ts";
import { isProjectHeld } from "./project-status.ts";

// Match roadmap progress, including older rows whose status and timestamp disagree.
const finished = ["done", "merged", "archived"];
class ScopeChanged extends Error {}

function identities({ t }: Store) {
  return { itemId: t.item.id, projectId: t.item.project_id, assigned: t.project.team_name, team: t.team.name };
}

// Include the source even when it blocks nothing. The same predicate discovers and
// re-reads every target, including tasks that were ineligible during discovery.
function involved({ q, t }: Store, id: string) {
  const link = t.itemLink;
  const targets = q.select({ id: link.toItem }).from(link).where(and(eq(link.fromItem, id), eq(link.relType, "blocks")));
  return or(eq(t.item.id, id), inArray(t.item.id, targets));
}

async function discover(tx: Store, id: string) {
  const { q, t } = tx;
  return q.select(identities(tx)).from(t.item).leftJoin(t.project, eq(t.project.id, t.item.project_id))
    .leftJoin(t.team, eq(t.team.name, t.project.team_name)).where(involved(tx, id)).orderBy(t.item.id);
}

function lock<T>(query: PromiseLike<T>, mode: "share" | "no key update") {
  return (query as unknown as { for(mode: string): Promise<T> }).for(mode);
}

async function prepare(tx: Store, id: string) {
  const { q, t } = tx;
  const rows = await discover(tx, id);
  const projects = rows.flatMap(r => r.projectId ? [r.projectId] : []);
  if (tx.kind === "postgres" && projects.length) {
    await lock(q.select({ id: t.project.id }).from(t.project)
      .where(inArray(t.project.id, projects)).orderBy(t.project.id), "share");
  }
  // Reciprocal and overlapping closes must start with the same item order.
  const items = q.select({ id: t.item.id, status: t.item.status, closed: t.item.closed_at }).from(t.item)
    .where(inArray(t.item.id, rows.map(r => r.itemId))).orderBy(t.item.id);
  const locked = tx.kind === "postgres" ? await lock(items, "no key update") : await items;
  const source = locked.find(r => r.id === id);
  if (!source || source.closed !== null || finished.includes(source.status)) return null;
  const teams = rows.flatMap(r => r.itemId !== id && r.team ? [r.team] : []);
  for (const team of [...new Set(teams)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)) await lockArchitectActivity(tx, team);
  return rows;
}

// One fresh statement after the guarded close. Other incoming blockers, tags and
// builds are evidence at this snapshot. Taking more row locks here could deadlock.
async function observe(tx: Store, id: string) {
  const { q, t } = tx;
  const { item, project, team, itemLink: link, itemTag, tag, spinoff: run } = t;
  const blocker = q.select({ id: item.id }).from(item)
    .where(and(isNull(item.closed_at), notInArray(item.status, finished))).as("blocker");
  const remaining = q.select({ id: link.fromItem }).from(link).innerJoin(blocker, eq(blocker.id, link.fromItem))
    .where(and(eq(link.toItem, item.id), ne(link.fromItem, link.toItem), eq(link.relType, "blocks")));
  const owner = q.select({ id: itemTag.tagId }).from(itemTag).innerJoin(tag, eq(tag.id, itemTag.tagId))
    .where(and(eq(itemTag.itemId, item.id), inArray(sql`lower(trim(${tag.name}))`, [NEEDS_OWNER_TAG, FOR_OWNER_TAG])));
  // Only a legacy row with no recorded item can be matched by a current or former ref.
  const ref = sql<string>`upper(trim(${run.ticket_ref}))`;
  const alias = q.select({ id: t.itemRef.item_id }).from(t.itemRef)
    .where(and(eq(t.itemRef.item_id, item.id), eq(t.itemRef.ref, ref)));
  const legacy = and(isNull(run.item_id), or(eq(run.ticket_ref, item.id), eq(item.ref, ref), exists(alias)));
  const live = q.select({ id: run.id }).from(run)
    .where(and(inArray(run.status, [...IN_FLIGHT]), or(eq(run.item_id, item.id), legacy)));
  return q.select({
    ...identities(tx), ref: item.ref, status: item.status, type: item.type, closed: item.closed_at,
    triage: item.triage, projectStatus: project.status, owner: exists(owner), live: exists(live), remaining: exists(remaining),
  }).from(item).leftJoin(project, eq(project.id, item.project_id)).leftJoin(team, eq(team.name, project.team_name))
    .where(involved(tx, id)).orderBy(item.id);
}

async function recordReleases(tx: Store, id: string, locked: Awaited<ReturnType<typeof discover>>, occurrence: string) {
  const now = new Date();
  const rows = await observe(tx, id);
  const current = rows.map(({ itemId, projectId, assigned, team }) => ({ itemId, projectId, assigned, team }));
  if (!isDeepStrictEqual(current, locked)) throw new ScopeChanged();
  for (const row of rows) {
    const { itemId, projectId, team } = row;
    if (itemId === id || !projectId || !team || isProjectHeld({ status: row.projectStatus }) ||
      row.type !== "task" || (row.status !== "open" && row.status !== "ready") ||
      row.closed !== null || row.triage || row.owner || row.live || row.remaining) continue;
    const scope = { projectId, itemId };
    if (await automationRestriction(tx, team, "architect", scope, now)) continue;
    const ref = row.ref ?? itemId;
    await recordArchitectMessage(tx, "dependency-release", `${occurrence}:${itemId}`, {
      ...scope, team, role: "architect", kind: "message", intent: "work", from: "dependency-release",
      ref, body: `${ref} in ${projectId} has no unfinished prerequisites. Review it for work.`, clientKey: crypto.randomUUID(),
    });
  }
}

/** Retry only scope drift. The savepoint releases all attempt locks and undoes
 * the move and decision before rediscovery. SQLite already holds BEGIN IMMEDIATE. */
export async function withDependencyRelease(tx: Store, id: string, write: (tx: Store, occurrence?: string) => Promise<void>) {
  const attempt = async (store: Store) => {
    const locked = await prepare(store, id);
    if (!locked) return write(store);
    const occurrence = crypto.randomUUID();
    await write(store, occurrence);
    await recordReleases(store, id, locked, occurrence);
  };
  if (tx.kind === "sqlite") return attempt(tx);
  for (let n = 0; n < 3; n++) {
    try {
      return await tx.txn("close and release dependencies", attempt);
    } catch (error) {
      if (!(error instanceof ScopeChanged)) throw error;
    }
  }
  throw new AppError("Dependencies changed while closing the item. Retry the close.");
}
