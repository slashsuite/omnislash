import { and, desc, eq, inArray, or, sql } from "../../../../cli/src/db/orm.ts";
import type { Store } from "../../../../cli/src/db/store.ts";
import { intakeView, releaseWorkspace } from "../../../../cli/src/release-intake.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

type Session = { person: { staff: unknown; personId: number }; smoke: boolean };
type Cursor = { ts: string; id: number };
type Entry = { ts: string; label: string; actor: string; imported?: true };
const none = { kind: "none" } as const;
const labels = new Map(Object.entries({
  "popia.mark": "POPIA items marked", "popia.record": "POPIA item recorded",
  "popia.sign": "POPIA item decided", "popia.reopen": "POPIA item reopened",
  "intake.edit": "Request edited", "intake.start_discovery": "Discovery approved",
  "intake.send_back": "Request sent back", "intake.reject": "Request rejected",
  "intake.budget": "Discovery budget saved", "intake.check": "Overlap check recorded",
  "intake.match": "Overlap match recorded", "overlap.check": "Overlap check recorded",
  "overlap.match": "Overlap match recorded", "overlap.decide": "Overlap decision recorded",
  "process.save": "Current process saved", "process.process": "Current process validated",
  "process.data": "Data map validated", "plan.add": "Planning item added", "plan.set": "Planning item updated",
  "scoping.plan": "Scoping plan saved", "scoping.cost": "Cost estimate saved",
  "scoping.conditions": "Rollout conditions saved", "snapshot.freeze": "Package frozen",
  "snapshot.plan_signed": "Plan signed", "snapshot.sign_pack_v2": "Package signed",
  "plan.resolve": "Planning item resolved", "plan.reopen": "Planning item reopened",
  "pack.record": "Package item recorded", "pack.check": "Package item checked",
  "steering.start": "Start approved", "steering.wait": "Start deferred", "steering.ceo": "CEO decision recorded",
  "staff.unused": "Staff record marked unused", "staff.collect": "Staff collection recorded",
  "staff.contest": "Staff record contested", "staff.notice": "Staff notice recorded",
  "staff.lift": "Staff restriction lifted", "staff.object": "Staff objection recorded",
  "staff.uphold": "Staff objection upheld", "staff.dismiss": "Staff objection dismissed",
  "staff.review": "Staff record reviewed", "staff.correct": "Staff record corrected",
  "staff.delete": "Staff record deleted", "staff.retain": "Staff retention recorded", "staff.dates": "Staff dates saved",
  "release.refuse_plan": "Plan refused", "staff.record": "Staff record saved",
  "staff.approve": "Staff record approved", "staff.baselineAgreed": "Staff baseline agreement recorded",
  "measure.define": "Measure defined", "measure.limits": "Measure limits saved",
  "measure.sign_pm": "Measure signed by project manager", "measure.sign_owner": "Measure signed by business owner",
  "baseline.record": "Baseline recorded", "baseline.totals": "Baseline totals saved",
  "baseline.approve": "Baseline approved", "baseline.collect": "Baseline collection recorded",
  "baseline.sign": "Baseline signed", "baseline.agree": "Baseline agreed",
}));

function parse(payload: string | null) {
  if (!payload) return;
  try {
    const { write, target, solo, person_id } = JSON.parse(payload);
    if (typeof write === "string" && write.trim() && typeof target === "string") return { write, target, solo, person_id };
  } catch {
    // A malformed journal entry cannot establish a link.
  }
}

// SQLite JSON functions reject otherwise valid imports beyond 1,000 levels.
const registered = new WeakSet<NonNullable<Store["sqlite"]>>();
function registerActivityField(db: NonNullable<Store["sqlite"]>) {
  if (registered.has(db)) return;
  db.function("activity_field", { deterministic: true, directOnly: true }, (raw: string, key: string) => {
    try {
      const value = JSON.parse(raw)?.[key];
      return typeof value === "string" && !value.includes("\0") ? value : null;
    } catch { return null; }
  });
  registered.add(db);
}

// Extract only the last top-level field, matching JSON.parse even for duplicate keys.
// PostgreSQL cannot decode escaped NUL or unpaired surrogates in text. Neither
// occurs in record identifiers. Keep escaped backslashes and the original payload.
function journalField(s: Store, e: Pick<Store["t"]["event"], "payload">, field: string) {
  if (s.kind === "postgres") {
    const escapes = String.raw`(?<!\\)((?:\\\\)*)\\u(?:0000|[dD][89a-fA-F][0-9a-fA-F]{2})`;
    const safe = sql`regexp_replace(${e.payload}, ${escapes}, ${String.raw`\1~`}, 'g')`;
    return sql`(case when pg_input_is_valid(${e.payload}, 'json') then ${safe}::json ->> ${field}::text end) collate "C"`;
  }
  registerActivityField(s.sqlite!);
  return sql`(case when instr(${e.payload}, char(0)) > 0 then null
    when json_valid(${e.payload}) then (select case when type = 'text' then value end
      from json_each(${e.payload}) where key = ${field} order by id desc limit 1)
    when length(${e.payload}) > 2000 then activity_field(${e.payload}, ${field})
    end) collate binary`;
}

function activityEvent(s: Store, e: Pick<Store["t"]["event"], "source" | "type" | "payload">, initiative: string, release: string) {
  const id = initiative + "/" + release;
  const { packageSnapshot: p, planningDetail: d } = s.t;
  const target = journalField(s, e, "target");
  const starts = (prefix: string) => eq(sql`substr(${target}, 1, ${prefix.length})`, prefix);
  const snapshots = s.q.select({ target: sql`'snapshot:' || ${p.id}` }).from(p).where(eq(p.release_id, id));
  const items = s.q.select({ target: sql`'planning:' || ${d.item_id}` }).from(d)
    .where(and(eq(d.initiative, initiative), eq(d.release, release)));
  return or(
    and(eq(e.source, "jasper"), eq(e.type, "jasper.write"), or(
      inArray(target, [id, "intake:" + id, "process:" + id, "release:" + id]),
      starts(id + "/"), ...["planning", "staff-record", "measure", "baseline"].map(kind => starts(kind + ":" + id + ":")),
      inArray(target, snapshots), inArray(target, items),
    )),
    and(eq(e.source, "hub"), eq(e.type, "history.imported"), eq(journalField(s, e, "release"), id)),
  );
}

function parseImported(payload: string | null) {
  if (!payload) return;
  try {
    const { release, key, action, fields } = JSON.parse(payload);
    if (typeof release !== "string" || typeof key !== "string" || !/^[A-Z]{1,3}[1-9]\d*$/.test(key)
      || !Array.isArray(fields) || !fields.every(f => typeof f === "string" && /^[A-Za-z]{1,20}$/.test(f))) return;
    if (action === "commented" && !fields.length) return { release, label: "Comment on " + key };
    if (action === "updated") return { release, label: key + " updated" + (fields.length ? ": " + fields.join(", ") : "") };
  } catch {
    // Ignore malformed imports.
  }
}

function linked(target: string, id: string, verified: Set<string>) {
  if (verified.has(target) || [id, "intake:" + id, "process:" + id, "release:" + id].includes(target)) return true;
  for (const prefix of [id + "/", "planning:" + id + ":"]) {
    if (target.startsWith(prefix) && target.slice(prefix.length).trim()) return true;
  }
  const [kind, release, revision, staffRevision, extra] = target.split(":");
  if (release !== id || extra !== undefined) return false;
  if (kind === "staff-record") return /^SR-(1|4)$/.test(revision ?? "") && /^\d+$/.test(staffRevision ?? "");
  return (kind === "measure" || kind === "baseline") && staffRevision === undefined && /^\d+$/.test(revision ?? "");
}

// Resolve indirect targets only for the current batch, never by parsing a snapshot's apparent release.
async function verifiedTargets(s: Store, targets: string[], initiative: string, release: string, id: string) {
  const { packageSnapshot: p, planningDetail: d } = s.t;
  const verified = new Set<string>();
  const snapshots = targets.filter(t => t.startsWith("snapshot:")).map(t => t.slice(9));
  const items = targets.filter(t => t.startsWith("planning:") && t !== "planning:add").map(t => t.slice(9));
  if (snapshots.length) {
    const rows = await s.q.select({ id: p.id }).from(p).where(and(eq(p.release_id, id), inArray(p.id, snapshots)));
    for (const row of rows) verified.add("snapshot:" + row.id);
  }
  if (items.length) {
    const rows = await s.q.select({ id: d.item_id }).from(d)
      .where(and(eq(d.initiative, initiative), eq(d.release, release), inArray(d.item_id, items)));
    for (const row of rows) verified.add("planning:" + row.id);
  }
  return verified;
}

export async function releaseActivity(s: Store, session: Session | null, initiative: string, release: string, older?: number) {
  if (!session?.person.staff) return none;
  const workspace = await releaseWorkspace(s, initiative, release);
  if (!workspace) return none;
  const view = await intakeView(s, staffDirectoryFor(s), session.person.personId, initiative, release);
  if (view.kind !== "ok" || view.initiative.workspace !== workspace) return none;

  const { signinPerson: person } = s.t;
  const showNames = !session.smoke && view.initiative.smoke_run_id === null;
  const matches: { ts: string; label: string; actor: string | null; imported?: true }[] = [];
  // Keep the journal's exact timestamp ordering even for older or malformed timestamp strings.
  let cursor: Cursor | null = null;
  if (older !== undefined) {
    const [position] = await s.q.query.event.findMany({
      columns: { ts: true, id: true },
      where: e => and(eq(e.id, older), activityEvent(s, e, initiative, release)),
    });
    if (!position) return none;
    cursor = position;
  }
  for (let batch = 0; batch < 10; batch++) {
    const before: Cursor | null = cursor;
    const events = await s.q.query.event.findMany({
      columns: { ts: true, id: true, source: true, actor: true, payload: true },
      where: (e, { lt }) => and(activityEvent(s, e, initiative, release),
        before ? or(lt(e.ts, before.ts), and(eq(e.ts, before.ts), lt(e.id, before.id))) : undefined),
      orderBy: e => [desc(e.ts), desc(e.id)], limit: 100,
    });
    const writes = events.map(e => e.source === "jasper" ? parse(e.payload) : undefined);
    const verified = await verifiedTargets(s, writes.flatMap(w => w ? [w.target] : []), initiative, release, view.release.id);
    let examined = 0;
    for (const { ts, id, actor, source, payload } of events) {
      cursor = { ts, id };
      const write = writes[examined++];
      // Interpret unzoned journal dates as UTC once, independent of the viewer's time zone.
      const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(ts) ? ts : ts.replace(" ", "T") + "Z");
      if (!Number.isFinite(time)) continue;
      const timestamp = new Date(time).toISOString();
      if (source === "hub") {
        const entry = parseImported(payload);
        if (entry?.release !== view.release.id) continue;
        matches.push({ ts: timestamp, actor: null, label: entry.label, imported: true });
      } else {
        if (!write || !linked(write.target, view.release.id, verified)) continue;
        const solo = write.solo === true && verified.has(write.target) && write.target.startsWith("snapshot:") &&
          Number.isSafeInteger(write.person_id) && actor === "person:" + write.person_id &&
          ["snapshot.plan_signed", "snapshot.sign_pack_v2"].includes(write.write);
        const label = labels.get(write.write) ?? "Release updated";
        matches.push({ ts: timestamp, actor, label: solo ? label + " (Solo sign-off)" : label });
      }
      if (matches.length === 25) break;
    }
    if (examined === events.length && events.length < 100) cursor = null;
    if (!cursor || matches.length === 25) break;
  }

  const names = new Map<string, string>();
  const ids = matches.flatMap(({ actor }) => {
    const id = Number(actor?.slice(7));
    return actor === "person:" + id && Number.isSafeInteger(id) && id > 0 ? [id] : [];
  });
  if (showNames && ids.length) {
    const people = await s.q.select({ id: person.id, name: person.name }).from(person).where(inArray(person.id, ids));
    for (const { id, name } of people) {
      if (/^[\p{L}][\p{L}\p{M} .’'-]*$/u.test(name.trim())) names.set("person:" + id, name.trim());
    }
  }
  const rows: Entry[] = matches.map(({ actor, ...entry }) => ({ ...entry, actor: names.get(actor ?? "") ?? "Staff member" }));
  return { kind: "ok" as const, rows, cursor: cursor?.id ?? null };
}
