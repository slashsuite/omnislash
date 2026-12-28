import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import type { Store } from "./db/store.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";
import { packV2 } from "./pack-v2.ts";
import { planList } from "./commands/plan.ts";
import { processRecord } from "./current-process.ts";
import { evidenceNeedsConfirmation, validDate } from "../../../platform/state-machine/src/release-checks.ts";

type Link = { store: string; key: string };
type Revision = Link & { revision: number };
type Assignment = { ownerPersonId: number; inputs: Link[] };
type Target = { initiative: string; release: string; workspace: "live" | "test" };
type Item = { key: string; expected: number };
export type AssignInput = Target & Item & Assignment;
export type ConfirmInput = Target & Item & { seq: number; inputs: Revision[] };
type Pack = Awaited<ReturnType<typeof packV2>>;
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const counter = (n: number) => n === 0 || positive(n) && n < 2147483647;
function parse(raw: string) {
  try { return JSON.parse(raw); } catch { return null; }
}
function validLinks(links: Link[], shown = false) {
  return Array.isArray(links) && links.length > 0 && links.every(link => link &&
    typeof link.key === "string" && link.key.trim() === link.key &&
    (link.store === "question" && !!link.key || link.store === "process" && link.key === "current" ||
      link.store === "staff-rule" && ["SR-1", "SR-4"].includes(link.key)) &&
    Object.keys(link).length === (shown ? 3 : 2) && (!shown || positive((link as Revision).revision))) &&
    new Set(links.map(id)).size === links.length;
}
const id = (link: Link) => link.store + ":" + link.key;
const ordered = <T extends Link>(links: T[]) => [...links].sort((a,b) => id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0);
const validStamp = (by: string, at: string) => /^person:[1-9]\d*$/.test(by) &&
  positive(Number(by.slice(7))) && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;
export const displayName = (name: string, personId: number) =>
  name.trim() && !name.includes("@") ? name.trim() : "Staff member " + personId;

function validStaffRecord(raw: string, rule: string) {
  const record = parse(raw);
  const date = (value: unknown) => typeof value === "string" && validDate(value);
  const words = (value: unknown) => typeof value === "string" && !!value.trim() && value.length <= 500;
  const copies = (list: unknown) => Array.isArray(list) && new Set(list).size === list.length &&
    list.every(value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value));
  if (!record || !copies(record.corrected) || !copies(record.deleted) ||
    !record.dates || typeof record.dates !== "object" || Array.isArray(record.dates)) return false;
  const fields = rule === "SR-1" ? ["baselineAgreed", "cancel", "close"] : ["applicationEnd"];
  if (!Object.entries(record.dates).every(([key, value]) => fields.includes(key) && date(value))) return false;
  for (const key of ["approvedOn", "approvedApplicationEnd", "firstUse", "firstApproval", "completedOn"])
    if (key in record && !date(record[key])) return false;
  for (const key of ["solo", "contested", "notified"])
    if (key in record && typeof record[key] !== "boolean") return false;
  for (const key of ["declarationRevision", "endRevision"])
    if (key in record && !counter(record[key])) return false;
  if ("objection" in record && !["pending", "valid"].includes(record.objection)) return false;
  if ("retention" in record && (!words(record.retention?.reason) || !date(record.retention?.until))) return false;
  if (record.applicability === "unused") return !("policy" in record);
  const policy = record.policy;
  return record.applicability === "used" && policy?.ground === "s11(1)(f)" &&
    copies(policy.copies) && policy.copies.length > 0 && policy.copies.length <= 100 &&
    ["purpose", "reason", "readers", "notice", "access", "correction", "restriction"].every(key => words(policy[key]));
}

async function dependencies(s: Store, releaseId: string, links?: Link[]) {
  const needs = (store: string, key?: string) => !links || links.some(link =>
    link.store === store && (key === undefined || key === link.key));
  const [initiative, release] = releaseId.split("/");
  const questions = needs("question") ? await planList(s, { initiative: initiative!, release: release!, kind: "question" }) : [];
  const result = questions.filter(q => needs("question", q.key) && positive(q.revision))
    .map(q => ({ store: "question", key: q.key, title: q.title, revision: q.revision }));
  const r = s.t.staffRecord;
  const rules = needs("staff-rule") ? await s.q.select().from(r).where(eq(r.release_id, releaseId)) : [];
  for (const row of rules) {
    if (!needs("staff-rule", row.rule)) continue;
    if (["SR-1", "SR-4"].includes(row.rule) && positive(row.revision) && validStaffRecord(row.evidence, row.rule))
      result.push({ store: "staff-rule", key: row.rule, title: "Staff rule", revision: row.revision });
  }
  const process = needs("process") ? await processRecord(s, releaseId).catch(() => null) : null;
  if (process && positive(process.revision))
    result.push({ store: "process", key: "current", title: "Current process", revision: process.revision });
  return result;
}

export async function readScopingEvidence(s: Store, directory: StaffDirectory, releaseId: string,
  pack: Pack, viewer: number, editable: boolean, save?: AssignInput | ConfirmInput) {
  const { scopingRecord: a, evidenceConfirmation: c, signinPerson: p } = s.t;
  const assignments = await s.q.select().from(a).where(and(eq(a.release_id, releaseId), eq(a.kind, "evidence"), save && eq(a.key, save.key)))
    .orderBy(desc(a.revision));
  const confirmations = await s.q.select().from(c).where(and(eq(c.release_id, releaseId), save && eq(c.evidence, save.key))).orderBy(desc(c.seq));
  const choices = await dependencies(s, releaseId, save?.inputs);
  const owners = new Map<number, { name: string; active: boolean }>();
  const facts = [...pack.facts.claims, ...pack.facts.purposes];
  const rows = [];
  for (const { key, record } of pack.items) {
    if (save && key !== save.key) continue;
    const latest = assignments.find(row => row.key === key);
    const last = confirmations.find(row => row.evidence === key);
    const raw = latest && parse(latest.record);
    const assignment: Assignment | null = latest && positive(latest.revision) &&
      validStamp(latest.recorded_by, latest.recorded_at) && raw && Object.keys(raw).length === 2 &&
      positive(raw.ownerPersonId) && validLinks(raw.inputs) ? raw : null;
    const ownerPersonId = assignment?.ownerPersonId ?? 0;
    if (!save && ownerPersonId && !owners.has(ownerPersonId)) {
      const [person] = await s.q.select({ name: p.name, subject: p.google_sub }).from(p).where(eq(p.id, ownerPersonId));
      const active = !!person && person.subject !== "jasper-smoke" &&
        !!await resolveActor(s, directory, { personId: ownerPersonId }, { releaseId }).catch(() => null);
      owners.set(ownerPersonId, { active, name: displayName(person?.name ?? "", ownerPersonId) });
    }
    const owner = owners.get(ownerPersonId);
    const links = assignment?.inputs ?? [];
    const inputs = links.flatMap(link => {
      const choice = choices.find(option => id(option) === id(link));
      return choice ? [{ ...link, revision: choice.revision }] : [];
    });
    const complete = !!facts.find(item => item.key === key)?.linksComplete;
    const active = save ? viewer === ownerPersonId : !!owner?.active;
    const available = complete && active && inputs.length === links.length;
    const expected = latest?.revision ?? 0;
    const snapshot = { releaseId, evidenceKey: key, ownerPersonId, assignmentRevision: expected, inputs };
    const against = last && parse(last.against);
    const confirmed = last && validStamp(last.confirmed_by, last.confirmed_at) && against &&
      Object.keys(against).length === 5 ? { ...against, seq: last.seq, confirmedByPersonId: Number(last.confirmed_by.slice(7)) } : null;
    const changedSinceValidation = evidenceNeedsConfirmation({ ...snapshot, ownerActive: available }, confirmed);
    const e = record.evidence;
    const dependents = !complete ? ["complete pack links"] : e.kind === "plan" ?
      [e.requirement.key, e.criterion.key] : [e.condition.key];
    rows.push({ key, expected, seq: last?.seq ?? 0, ownerPersonId, owner: owner?.name ?? "", links, inputs,
      complete, dependents, changedSinceValidation, confirmedAt: changedSinceValidation ? null : last!.confirmed_at,
      canConfirm: editable && available && changedSinceValidation && viewer === ownerPersonId });
  }
  return { rows, choices };
}

export function assignEvidence(s: Store, directory: StaffDirectory, personId: number, input: AssignInput) {
  return write(s, directory, personId, input, true);
}
export function confirmEvidence(s: Store, directory: StaffDirectory, personId: number, input: ConfirmInput) {
  return write(s, directory, personId, input, false);
}
async function write(store: Store, directory: StaffDirectory, personId: number, input: AssignInput | ConfirmInput, assign: boolean) {
  const data = structuredClone(input);
  if (!data || Object.keys(data).length !== 7 || !positive(personId) || !counter(data.expected) ||
    typeof data.initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(data.initiative) ||
    typeof data.release !== "string" || !/^R\d+$/.test(data.release) || !["live","test"].includes(data.workspace) ||
    typeof data.key !== "string" || !/^[CP]-[1-9]\d*$/.test(data.key) || !validLinks(data.inputs, !assign) ||
    (assign ? !("ownerPersonId" in data && positive(data.ownerPersonId)) : !("seq" in data && counter(data.seq))))
    throw new Error("Invalid evidence");
  const { initiative, release, workspace, key, expected } = data;
  const releaseId = initiative + "/" + release;
  const validate = async (tx: Store) => {
    const { q, t } = tx;
    const { signinPerson: p, initiative: i, initiativeRelease: r } = t;
    if (tx.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    // Staff-rule writers lock their person before the release. Keep that order for both people.
    const ids = "ownerPersonId" in data ? [personId, data.ownerPersonId] : [personId];
    const people = await lockIntakeRows(tx, q.select({ id: p.id }).from(p).where(inArray(p.id, ids)).orderBy(p.id));
    const person = people.find(p => p.id === personId);
    const [row] = await lockIntakeRows(tx, q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state })
      .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId))));
    if (!person || !row || row.smoke !== null || await smokeSubject(tx, personId) ||
      await releaseWorkspace(tx, initiative, release) !== workspace || row.stage !== 3 || row.state !== "active" ||
      !(await scopingEdit(tx, releaseId)).editable) throw new Error("Requires active unfrozen Scoping");
    const actor = await resolveActor(tx, directory, { personId }, { releaseId });
    if (!actor || (assign && !actor.roles.includes("pm"))) throw new Error("Invalid actor");
    const pack = await packV2(tx, { initiative, release });
    const evidence = await readScopingEvidence(tx, directory, releaseId, pack, personId, true, data);
    const item = evidence.rows.find(row => row.key === key);
    if (!item || item.expected !== expected) throw new Error("Stale evidence");
    if ("ownerPersonId" in data) {
      const { ownerPersonId, inputs } = data;
      const owner = people.find(p => p.id === ownerPersonId);
      if (!owner || await smokeSubject(tx, ownerPersonId) ||
        !await resolveActor(tx, directory, { personId: ownerPersonId }, { releaseId })) throw new Error("Inactive owner");
      if (inputs.some(link => !evidence.choices.some(choice => id(choice) === id(link))) ||
        item.ownerPersonId === ownerPersonId && Bun.deepEquals(ordered(inputs), ordered(item.links)))
        throw new Error("Invalid assignment");
    } else if (!item.canConfirm || item.seq !== data.seq || !Bun.deepEquals(ordered(data.inputs), ordered(item.inputs)))
      throw new Error("Stale evidence");
    return item;
  };
  return jasperWrite(store, { directory }, { personId }, {
    name: assign ? "scoping.assignEvidence" : "scoping.confirmEvidence",
    ...(assign && { owner: "record_evidence_owner" as const }), releaseId, target: releaseId + "/" + key,
    texts: {}, checkScreening: async tx => { await validate(tx); },
  }, async (tx, stamp) => {
    const item = await validate(tx);
    const at = new Date().toISOString();
    if ("ownerPersonId" in data) {
      const record = JSON.stringify({ ownerPersonId: data.ownerPersonId, inputs: ordered(data.inputs) });
      await tx.q.insert(tx.t.scopingRecord).values({ release_id: releaseId, kind: "evidence", key,
        revision: expected + 1, record, recorded_by: stamp.by, recorded_at: at });
    } else {
      const against = JSON.stringify({ releaseId, evidenceKey: key, ownerPersonId: item.ownerPersonId,
        assignmentRevision: item.expected, inputs: item.inputs });
      await tx.q.insert(tx.t.evidenceConfirmation).values({ release_id: releaseId, evidence: key,
        seq: item.seq + 1, against, confirmed_by: stamp.by, confirmed_at: at });
    }
  });
}
