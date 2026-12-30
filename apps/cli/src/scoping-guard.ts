import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Store } from "./db/store.ts";

// Journal payloads are nullable text. Guard parsing inside CASE, independent of predicate order.
export function eventField(s: Store, key: "release" | "snapshot" | "checkId", value: string | number) {
  const { payload } = s.t.event;
  if (s.kind === "postgres") {
    // JSON.parse accepts escaped NUL and unpaired surrogates that PostgreSQL cannot decode.
    // None can be part of a record key. Substitute only for matching, retaining the original payload.
    const escapes = String.raw`\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})`;
    const safe = sql`regexp_replace(${payload}, ${escapes}, ${String.raw`\\ufffd`}, 'g')`;
    const field = sql`(case when pg_input_is_valid(${payload}, 'json') then ${safe}::json end -> ${key}::text)`;
    if (typeof value === "string") return sql`json_typeof(${field}) = 'string' and ${field} #>> '{}' = ${value}`;
    return sql`case when json_typeof(${field}) = 'number' and pg_input_is_valid(${field}::text, 'float8')
      then ${field}::text::float8 = ${value} end`;
  }
  // Match JSON.parse's last key and distinguish numbers from booleans in SQLite.
  const type = typeof value === "number" ? sql`type in ('integer', 'real')` : sql`type = 'text'`;
  return sql`(select ${type} and atom = ${value}
    from json_each(case when instr(${payload}, char(0)) = 0 and json_valid(${payload}) then ${payload} end)
    where key = ${key} order by id desc limit 1)`;
}

export function refusalFilter(s: Store, release: string, snapshot: string, frozen: string, entered: string) {
  const e = s.t.event;
  return and(eq(e.source, "jasper"), eq(e.type, "release.refused"), gte(e.ts, frozen), gte(e.ts, entered),
    eventField(s, "release", release), eventField(s, "snapshot", snapshot));
}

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
  if (!active || latest.snapshot === null) return { editable: false, frozen: true };

  const refusals = await s.q
    .select({ payload: e.payload, actor: e.actor })
    .from(e)
    .where(refusalFilter(s, releaseId, latest.snapshot, latest.at, latest.entered));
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
