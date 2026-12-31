import { createHash } from "node:crypto";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { addOverlapCheck, listOverlapChecks } from "./overlap.ts";
import { parseDate } from "./overnight.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { eventField, eventRelease, scopingEdit } from "./scoping-guard.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

function day(ts: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(ts) ||
    !Number.isFinite(Date.parse(ts)) || Date.parse(ts) > Date.now()) return "";
  return new Date(ts).toISOString() === ts.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z") ? ts.slice(0, 10) : "";
}

function payload(raw: string | null) {
  try { return JSON.parse(raw ?? "null") as Record<string, unknown> | null; }
  catch { return null; }
}

export async function readScopingOverlap(s: Store, initiative: string, release: string, entered: string, lock = false) {
  const releaseId = initiative + "/" + release;
  const { planningDetail: d, item: i, event: e } = s.t;
  const query = s.q.select({ id: i.id, key: d.key, revision: d.revision, title: i.title, state: d.scope_state, created: i.created_at })
    .from(d).innerJoin(i, eq(i.id, d.item_id))
    .where(and(eq(d.initiative, initiative), eq(d.release, release), eq(d.kind, "scope"))).orderBy(i.id);
  const items = lock ? await lockIntakeRows(s, query) : await query;
  const fingerprint = createHash("sha256").update(JSON.stringify(items.map(x =>
    [x.id, x.key, x.revision, x.title, x.state]))).digest("hex");
  const changes = items.length ? await s.q.select().from(e).where(and(eq(e.source, "jasper"),
    eq(e.type, "scope.changed"), inArray(e.item_id, items.map(x => x.id)))) : [];
  const days = items.length ? items.map(x => day(x.created)) : [day(entered)];
  const byId = new Map(items.map(x => [x.id, x]));
  for (const change of changes) {
    const item = byId.get(change.item_id!);
    const data = payload(change.payload);
    // Earlier revisions may have belonged to a different release before a move.
    if (item && typeof data?.release === "string" && data.release.startsWith(initiative + "/") &&
      /^R\d+$/.test(data.release.slice(initiative.length + 1)) && data.release !== releaseId &&
      typeof data.revision === "number" && data.revision < item.revision) continue;
    days.push(item && data?.release === releaseId && data.key === item.key &&
      typeof data.revision === "number" && Number.isInteger(data.revision) && data.revision > 0 &&
      data.revision <= item.revision ? day(change.ts) : "");
  }
  const scopeChangedOn = days.includes("") ? "" : days.sort().at(-1)!;
  const workspace = await releaseWorkspace(s, initiative, release);
  const latest = workspace && (await listOverlapChecks(s, initiative, release)).find(c => c.stage === "scoping");
  const today = new Date().toISOString().slice(0, 10);
  let blocked = scopeChangedOn ? null : "Scope history is invalid.";
  if (latest) {
    try {
      if (parseDate(latest.checked_on, "checked") > today) blocked = "The latest check is in the future.";
      if (parseDate(latest.due_on, "due") < latest.checked_on) blocked = "The latest due date is invalid.";
    } catch { blocked = "The latest check has an invalid date."; }
    if (latest.matches.some(m => m.decision !== "same" && m.decision !== "different")) blocked = "Resolve outstanding matches before another review.";
  }
  let overlapOn = null;
  if (workspace && latest && !blocked && latest.checked_on >= scopeChangedOn) {
    // Attribute each event by its declared release, independently of the check owner.
    const { initiativeRelease: r, initiative: owner } = s.t;
    const prefix = workspace === "test" ? "TEST-" : "PRJ-";
    const validKey = s.kind === "postgres"
      ? sql`${owner.key} ~ ${"^" + prefix + "[0-9]+$"}`
      : sql`${owner.key} glob ${prefix + "[0-9]*"} and substr(${owner.key}, ${prefix.length + 1}) not glob '*[^0-9]*'`;
    const check = and(eq(e.source, "jasper"), eq(e.type, "scoping.overlap"), eventField(s, "checkId", latest.id));
    const copies = s.q.select({ n: count() }).from(e)
      .innerJoin(r, eq(r.id, eventRelease(s)))
      .innerJoin(owner, eq(owner.key, r.initiative_key))
      .where(and(check, eq(owner.workspace, workspace), validKey, sql`${r.id} = ${owner.key} || '/R' || ${r.seq}`));
    const [proof] = await s.q.select({ actor: e.actor, ts: e.ts, payload: e.payload }).from(e)
      .where(and(check, eventField(s, "release", releaseId), sql`(${copies}) = 1`));
    const data = proof && payload(proof.payload);
    if (proof && data?.checkId === latest.id && data.release === releaseId && data.fingerprint === fingerprint &&
      proof.actor === latest.recorded_by && /^person:[1-9]\d*$/.test(latest.recorded_by) &&
      day(proof.ts) === latest.checked_on) overlapOn = latest.checked_on;
  }
  return { scopeChangedOn, overlapOn, today, checkedOn: latest?.checked_on ?? null, dueOn: latest?.due_on ?? null,
    fingerprint, expected: latest?.id ?? null, blocked,
    reason: blocked ?? (overlapOn ? null : latest ? "The latest check does not verify the current scope." : "No Scoping review recorded.") };
}

export async function saveScopingOverlap(store: Store, directory: StaffDirectory, personId: number, input: unknown) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 7) throw new Error("Invalid review");
  const { initiative, release, workspace, expected, fingerprint, confirmed, dueOn } = { ...input } as Record<string, unknown>;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) ||
    (workspace !== "live" && workspace !== "test") || confirmed !== true ||
    (expected !== null && (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected <= 0)) ||
    typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint) || typeof dueOn !== "string" ||
    !Number.isSafeInteger(personId) || personId <= 0) throw new Error("Invalid review");
  const checkedOn = new Date().toISOString().slice(0, 10);
  if (parseDate(dueOn, "due") < checkedOn) throw new Error("Due before check");
  const releaseId = initiative + "/" + release;
  const validate = async (tx: Store) => {
    const { q, t } = tx;
    const { signinPerson: p, initiative: i, initiativeRelease: r } = t;
    if (tx.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    const [person] = await lockIntakeRows(tx, q.select().from(p).where(eq(p.id, personId)));
    const [row] = await lockIntakeRows(tx, q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state, entered: r.stage_entered_at })
      .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId))));
    if (!person || !row || row.smoke !== null || await smokeSubject(tx, personId) ||
      await releaseWorkspace(tx, initiative, release) !== workspace || row.stage !== 3 || row.state !== "active" ||
      !(await scopingEdit(tx, releaseId)).editable) throw new Error("Requires active unfrozen Scoping");
    const actor = await resolveActor(tx, directory, { personId }, { releaseId });
    if (!actor?.roles.includes("pm")) throw new Error("PM required");
    const current = await readScopingOverlap(tx, initiative, release, row.entered, true);
    if (current.blocked || current.expected !== expected || current.fingerprint !== fingerprint || current.today !== checkedOn)
      throw new Error("Stale review");
  };
  return addOverlapCheck(store, directory, { personId }, { initiative, release, stage: "scoping", checkedOn, dueOn },
    validate, async (tx, check) => {
      const ts = new Date().toISOString();
      if (ts.slice(0, 10) !== checkedOn) throw new Error("Stale review");
      await tx.q.insert(tx.t.event).values({
        ts, source: "jasper", type: "scoping.overlap", actor: check.recorded_by,
        payload: JSON.stringify({ release: releaseId, checkId: check.id, fingerprint }),
      });
    });
}
