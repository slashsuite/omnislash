import { and, desc, eq } from "drizzle-orm";
import { automationRestriction, lockArchitectActivity } from "./architect-activity.ts";
import type { Store } from "./db/store.ts";
import { completed, eligible, lockReleaseItems, notifyRelease, observe } from "./dependency-release.ts";
import { UnknownTeamError } from "./project.ts";
import { getTeam } from "./team.ts";

export interface ReleaseResult {
  written: Array<{ id: number; kind: "dependency-release"; ref: string }>;
}

/** Discovery grants no authority. Lock the whole batch in close order before
 * checking the original occurrence, so overlapping ticks cannot invert locks. */
export function reconcileDependencyReleases(store: Store, team: string): Promise<ReleaseResult> {
  return store.txn("reconcile dependency releases", async tx => {
    if (!await getTeam(tx, team)) throw new UnknownTeamError(team);
    const { q, t } = tx;
    const p = t.pendingDependencyRelease;
    const batch = await q.select().from(p).where(eq(p.team, team)).orderBy(p.queue_at, p.target).limit(32);
    const written: ReleaseResult["written"] = [];
    if (!batch.length) return { written };
    await lockReleaseItems(tx, batch.flatMap(r => r.source_project ? [r.source_project, r.project] : [r.project]),
      batch.flatMap(r => [r.source, r.target]));
    await lockArchitectActivity(tx, team);
    // Move restricted rows behind the tail even if the clock has not advanced.
    const [tail] = await q.select({ at: p.queue_at }).from(p).where(eq(p.team, team)).orderBy(desc(p.queue_at)).limit(1);
    const next = new Date(Math.max(Date.now(), tail ? Date.parse(tail.at) + 1 : 0)).toISOString();
    for (const r of batch) {
      const match = and(eq(p.team, team), eq(p.target, r.target), eq(p.close_occurrence, r.close_occurrence));
      if (!(await q.select({ target: p.target }).from(p).where(match)).length) continue;
      const rows = await observe(tx, r.source, r.target);
      const source = rows.find(row => row.itemId === r.source);
      const target = rows.find(row => row.itemId === r.target);
      if (!source || !completed(source) || source.projectId !== r.source_project || source.assigned !== r.source_team ||
        !target || target.team !== team || target.projectId !== r.project || !eligible(target)) {
        await q.delete(p).where(match);
        continue;
      }
      if (await automationRestriction(tx, team, "architect", { projectId: r.project, itemId: r.target })) {
        await q.update(p).set({ queue_at: next }).where(match);
        continue;
      }
      if (!(await q.delete(p).where(match).returning({ target: p.target })).length) continue;
      const entry = await notifyRelease(tx, team, r.project, target, r.close_occurrence);
      if (entry) written.push(entry);
    }
    return { written };
  });
}
