import { and, eq, inArray } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { hasOpenHold } from "./held-input.ts";
import { createItem } from "./items.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { POPIA, type Actor, checklist, markDiscovery, openChecklist, recordItem, reopenItems, signItem } from "./popia.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import { mayDecide, ownsWrite, resolveActor, type StaffDirectory } from "./staff.ts";

type Target = { initiative: string; release: string };
type Single = { id: string; revision: number };
export type PopiaAction =
  | { type: "mark"; ids: string[]; revisions: Record<string, number> }
  | Single & { type: "record"; applicable: boolean; keep: string[]; title: string; note: string; reason: string }
  | Single & { type: "sign"; decision: "cleared" | "not_applicable" | "adverse" }
  | Single & { type: "reopen"; reason: string };
type Input = Target & { workspace: "live" | "test"; revision: number; action: PopiaAction };
const ids = Object.keys(POPIA);

// The hold store expires old holds on every lookup. Roll that maintenance back
// on page loads so only writes can change the store.
async function previewHold(s: Store, target: string) {
  const rollback = new Error("Read-only hold preview");
  let held = false;
  try {
    await s.txn("preview Intake hold", async tx => {
      held = await hasOpenHold(tx, target);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  return held;
}

async function context(s: Store, directory: StaffDirectory, personId: number, target: Target, lock: boolean) {
  const { initiative, release } = target;
  const releaseId = initiative + "/" + release;
  const { q, t } = s;
  const { initiative: i, initiativeRelease: r, releaseIntake: a, intakeDecision: d, popiaHistory: h } = t;
  const people = q.select().from(t.signinPerson).where(eq(t.signinPerson.id, personId));
  const [person] = lock ? await lockIntakeRows(s, people) : await people;
  if (!person || await smokeSubject(s, personId)) throw new UsageError("Invalid session");
  const query = q.select({ project: i, rel: r }).from(i).innerJoin(r, eq(r.initiative_key, i.key))
    .where(and(eq(i.key, initiative), eq(r.id, releaseId)));
  const [row] = lock ? await lockIntakeRows(s, query) : await query;
  const workspace: "live" | "test" | null = await releaseWorkspace(s, initiative, release);
  if (!row || !workspace || row.project.smoke_run_id !== null) throw new UsageError("Invalid POPIA release");
  const requestQuery = q.select().from(a).where(eq(a.release_id, releaseId));
  const [request] = lock ? await lockIntakeRows(s, requestQuery) : await requestQuery;
  if (lock && s.kind === "postgres") {
    await lockIntakeRows(s, q.select().from(t.projectRole).where(eq(t.projectRole.initiative_key, initiative)));
    await lockIntakeRows(s, q.select().from(t.staffRole).where(eq(t.staffRole.email, person.email)));
    await lockIntakeRows(s, q.select().from(t.staffGrant).where(eq(t.staffGrant.grantee, person.email)));
  }
  const actor = await resolveActor(s, directory, { personId }, { releaseId });
  if (!actor) throw new UsageError("Active staff required");
  const pm = ownsWrite(actor, "record_popia");
  const officer = mayDecide(actor, "sign_popia_item");
  const { stage, state } = row.rel;
  const revision = request?.revision ?? 0;
  let readOnly = "";
  if (state !== "active" || ![1, 2, 3].includes(stage)) readOnly = "Editing requires an active release in stages 1 to 3.";
  else if (stage === 3 && !(await scopingEdit(s, releaseId)).editable) readOnly = "The package is frozen.";
  else if (stage === 1 && (!request || (await q.select().from(d).where(and(eq(d.release_id, releaseId), eq(d.revision, revision)))).length))
    readOnly = "Waiting for the requester to save a new version.";
  else if (!pm && !officer) readOnly = "Only the assigned PM, IO or deputy IO can edit these items.";
  else if (await (lock ? hasOpenHold : previewHold)(s, "intake:" + releaseId)) readOnly = "Resolve the open Intake hold first.";
  const rows = await checklist(s, target, lock);
  // Reopening retains the old record. Marks can change before the PM records again.
  const latest = new Map<string, { action: string; revision: number }>();
  if ([...rows.values()].some(item => item.reopened_reason)) {
    const history = await q.select({ id: h.pop_id, action: h.action, payload: h.payload }).from(h)
      .where(and(eq(h.initiative, initiative), eq(h.release, release), inArray(h.action, ["record", "reopen"])));
    for (const entry of history) {
      const n = JSON.parse(entry.payload).revision;
      if (n > (latest.get(entry.id)?.revision ?? 0)) latest.set(entry.id, { action: entry.action, revision: n });
    }
  }
  return { actor, pm, officer, stage, revision, workspace, readOnly, rows, updated: request?.updated_at,
    reopened: (id: string) => latest.get(id)?.action === "reopen" } as const;
}

export async function popiaView(s: Store, directory: StaffDirectory, personId: number, target: Target) {
  const { actor, pm, officer, revision, workspace, readOnly, rows, updated, reopened } = await context(s, directory, personId, target, false);
  const documents = new Map<string, { id: string; title: string; body: string | null }>();
  if (pm || officer) {
    const refs = [...rows.values()].flatMap(row => [...JSON.parse(row.evidence), ...JSON.parse(row.exception_evidence)] as string[]);
    const t = s.t.item;
    if (refs.length) for (const doc of await s.q.select({ id: t.id, title: t.title, body: t.body }).from(t).where(inArray(t.id, refs)))
      documents.set(doc.id, doc);
  }
  const evidence = (json: string) => (JSON.parse(json) as string[]).map(id => documents.get(id) ?? { id, title: "Missing evidence", body: null });
  return { initiative: target.initiative, release: target.release, workspace, revision, readOnly,
    canRecord: !readOnly && pm, canDecide: !readOnly && officer, canReopen: !readOnly && (pm || officer),
    rows: Object.entries(POPIA).map(([id, name]) => {
      const row = rows.get(id);
      const status = row?.decision === "cleared" ? "Cleared" : row?.decision === "not_applicable" ? "Exempt"
        : row?.decision === "adverse" ? "Rejected" : reopened(id) ? "Reopened" : row?.applicable != null ? "Waiting for IO" : "To record";
      return { id, name, discovery: !!row?.discovery, status, revision: pm || officer ? row?.revision ?? 0 : 0,
        ...(row && (pm || officer) && { detail: {
          applicable: row.applicable, reason: row.reason, evidence: evidence(row.evidence), recordedBy: row.recorded_by, recordedAt: row.recorded_at,
          decidedBy: row.decided_by, exception: !!row.exception, exceptionEvidence: evidence(row.exception_evidence),
          reopenedReason: row.reopened_reason, changed: !!(updated && row.decided_at && updated > row.decided_at),
          own: officer && !actor.roles.includes("io") && row.recorded_by?.trim().toLowerCase() === actor.email,
        } }) };
    }) } as const;
}

export async function reviewPopia(s: Store, directory: StaffDirectory, { personId }: { personId: number }, input: Input) {
  const { initiative, release, workspace, revision, action } = input;
  const target = { initiative, release };
  const releaseId = initiative + "/" + release;
  if (!["mark", "record", "sign", "reopen"].includes(action?.type) || typeof initiative !== "string" || typeof release !== "string"
    || !Number.isSafeInteger(revision) || (action.type === "mark"
      ? !Array.isArray(action.ids) || !action.ids.every(id => ids.includes(id)) || !action.revisions
      : !ids.includes(action.id) || !Number.isSafeInteger(action.revision))
    || (action.type === "record" && (typeof action.applicable !== "boolean" || !Array.isArray(action.keep)
      || ![action.title, action.note, action.reason].every(v => typeof v === "string")))
    || (action.type === "reopen" && typeof action.reason !== "string")) throw new UsageError("Invalid POPIA review");
  async function current(tx: Store) {
    const c = await context(tx, directory, personId, target, true);
    if (workspace !== c.workspace) throw new UsageError("Invalid POPIA workspace");
    if (c.stage === 1 && revision !== c.revision) throw new UsageError("Stale request revision. Reload items.");
    if (c.readOnly) throw new UsageError(c.readOnly);
    if (!(action.type === "sign" ? c.officer : action.type === "reopen" ? c.pm || c.officer : c.pm))
      throw new UsageError("Current assignment required");
    if (action.type === "mark" ? ids.some(id => action.revisions[id] !== (c.rows.get(id)?.revision ?? 0))
      : c.rows.get(action.id)?.revision !== action.revision) throw new UsageError("Stale POPIA revision. Reload items.");
    if (action.type === "sign" && c.reopened(action.id)) throw new UsageError("PM must record this item again");
    if (action.type === "reopen" && !c.rows.get(action.id)?.decision) throw new UsageError("Decision required");
    if (action.type === "record") {
      const known = new Set<string>(JSON.parse(c.rows.get(action.id)!.evidence));
      if (action.keep.some(id => !known.has(id))) throw new UsageError("Invalid evidence");
    }
    const roles = c.actor.roles.filter((role): role is Actor["roles"][number] => ["pm", "io", "deputy_io", "project_deputy"].includes(role));
    return { actor: { email: c.actor.email, roles, session: true }, open: c.rows.size > 0 };
  }
  await jasperWrite(s, { directory }, { personId }, {
    name: "popia." + action.type, releaseId, target: releaseId + "/" + (action.type === "mark" ? "POPIA" : action.id),
    texts: action.type === "record" ? { title: action.title, note: action.note, reason: action.reason }
      : action.type === "reopen" ? { reason: action.reason } : {},
    ...(action.type === "sign" ? { decision: "sign_popia_item" as const } : action.type === "reopen" ? {} : { owner: "record_popia" as const }),
    checkScreening: async tx => { await current(tx); },
  }, async (tx, stamp) => {
    const { actor, open } = await current(tx);
    if (actor.email !== stamp.accountable) throw new UsageError("Authority changed. Reload items.");
    switch (action.type) {
      case "mark":
        if (!open) await openChecklist(tx, target, actor);
        return markDiscovery(tx, target, action.ids, actor, undefined, open ? action.revisions : Object.fromEntries(ids.map(id => [id, 1])));
      case "record": {
        const evidence = action.applicable ? [...action.keep] : [];
        const title = action.title.trim(), body = action.note.trim();
        if (action.applicable && (title || body)) {
          if (!title || !body) throw new UsageError("Give the evidence a title and note");
          evidence.push(await createItem(tx, { type: "reference", title, body }));
        }
        return recordItem(tx, target, action.id, { applicable: action.applicable, evidence,
          ...(!action.applicable && { reason: action.reason.trim() }) }, actor, action.revision);
      }
      case "sign": return signItem(tx, target, action.id, { decision: action.decision }, actor, action.revision);
      case "reopen": return reopenItems(tx, target, { [action.id]: action.revision }, action.reason.trim(), actor);
    }
  });
}
