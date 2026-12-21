import { and, desc, eq, gte } from "drizzle-orm";
import type { Store } from "./db/store.ts";

// Writers hold the release row lock through the edit. Unlocked reads are advisory.
export async function scopingEdit(s: Store, releaseId: string): Promise<{ editable: boolean; frozen: boolean }> {
  const { packageSnapshot: f, initiativeRelease: r, event: e } = s.t;
  const [latest] = await s.q
    .select({ snapshot: f.id, at: f.frozen_at, stage: r.stage, state: r.state, entered: r.stage_entered_at })
    .from(r)
    .leftJoin(f, eq(f.release_id, r.id))
    .where(eq(r.id, releaseId))
    .orderBy(desc(f.n))
    .limit(1);
  if (!latest) return { editable: false, frozen: false };
  const active = latest.stage === 3 && latest.state === "active";
  if (latest.at === null) return { editable: active, frozen: false };
  if (!active) return { editable: false, frozen: true };

  const refusals = await s.q
    .select({ payload: e.payload, actor: e.actor })
    .from(e)
    .where(and(eq(e.source, "jasper"), eq(e.type, "release.refused"), gte(e.ts, latest.at), gte(e.ts, latest.entered)));
  const editable = refusals.some(({ payload, actor }) => {
    if (!payload || !actor || !/^person:[1-9]\d*$/.test(actor)) return false;
    try {
      const decision = JSON.parse(payload);
      return (
        decision?.release === releaseId &&
        decision.snapshot === latest.snapshot &&
        typeof decision.reason === "string" &&
        !!decision.reason.trim()
      );
    } catch {
      return false;
    }
  });
  return { editable, frozen: !editable };
}
