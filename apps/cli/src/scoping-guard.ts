import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Store } from "./db/store.ts";

const registered = new WeakSet<NonNullable<Store["sqlite"]>>();

// SQLite stops at 1,000 levels and can round real numbers differently from JSON.parse.
function registerJournalMatch(db: NonNullable<Store["sqlite"]>) {
  if (registered.has(db)) return;
  db.function("scoping_json_match", { deterministic: true, directOnly: true },
    (raw: string, key: string, value: string | number) => {
      try { return JSON.parse(raw)?.[key] === value ? 1 : 0; }
      catch { return 0; }
    });
  db.function("scoping_release", { deterministic: true, directOnly: true }, (raw: string) => {
    try {
      const release = JSON.parse(raw)?.release;
      return typeof release === "string" && !release.includes("\0") ? release : null;
    } catch { return null; }
  });
  registered.add(db);
}

function postgresField(s: Store, key: string) {
  const { payload } = s.t.event;
  // JSON.parse accepts escaped NUL and unpaired surrogates that PostgreSQL cannot decode.
  // None can be part of a record key. Substitute only for matching, retaining the original payload.
  const escapes = String.raw`\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})`;
  const safe = sql`regexp_replace(${payload}, ${escapes}, ${String.raw`\\ufffd`}, 'g')`;
  return sql`(case when pg_input_is_valid(${payload}, 'json') then ${safe}::json end -> ${key}::text)`;
}

export function eventRelease(s: Store) {
  if (s.kind === "postgres") {
    const field = postgresField(s, "release");
    return sql`case when json_typeof(${field}) = 'string' then ${field} #>> '{}' end`;
  }
  registerJournalMatch(s.sqlite!);
  const { payload } = s.t.event;
  return sql`case when instr(${payload}, char(0)) = 0 then scoping_release(${payload}) end`;
}

// Journal payloads are nullable text. Guard parsing inside CASE, independent of predicate order.
export function eventField(s: Store, key: "release" | "snapshot" | "checkId", value: string | number) {
  const { payload } = s.t.event;
  if (s.kind === "postgres") {
    const field = postgresField(s, key);
    if (typeof value === "string") return sql`json_typeof(${field}) = 'string' and ${field} #>> '{}' = ${value}`;
    return sql`case when json_typeof(${field}) = 'number' and pg_input_is_valid(${field}::text, 'float8')
      then ${field}::text::float8 = ${value} end`;
  }
  // Match JSON.parse's last key and distinguish numbers from booleans in SQLite.
  registerJournalMatch(s.sqlite!);
  const exact = sql`scoping_json_match(${payload}, ${key}, ${value})`;
  const match = typeof value === "number"
    ? sql`case when type = 'real' then ${exact} else type = 'integer' and atom = ${value} end`
    : sql`type = 'text' and atom = ${value}`;
  return sql`case
    when instr(${payload}, char(0)) > 0 then 0
    when json_valid(${payload}) then (select ${match}
      from json_each(${payload}) where key = ${key} order by id desc limit 1)
    when length(${payload}) > 2000 then ${exact}
    else 0 end`;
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
