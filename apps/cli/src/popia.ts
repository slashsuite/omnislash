import { UsageError } from "./errors.ts";
import { and, eq, inArray } from "drizzle-orm";
import type { Store } from "./db/store.ts";

export const POPIA = {
  "POP-1": "Accountability",
  "POP-2": "Processing limitation",
  "POP-3": "Purpose and retention",
  "POP-4": "Further processing",
  "POP-5": "Information quality",
  "POP-6": "Openness",
  "POP-7": "Security and operators",
  "POP-8": "Data subject participation",
  "POP-9": "Special personal information (s26 to 33)",
  "POP-10": "Prior authorisation (s57 tests, s58 outcome where triggered)",
  "POP-11": "Cross-border transfer (s72)",
  "POP-12": "Security compromise readiness (s22): the incident plan",
  "POP-13": "Children (s34 and 35)",
  "POP-14": "Reference to the IO's impact assessment covering the project (regulation 4(1)(b)) and its safeguards",
} as const;
const ids = Object.keys(POPIA);
type Release = { initiative: string; release: string };
type Role = "pm" | "io" | "deputy_io" | "project_deputy";
export type Actor = { email: string; roles: Role[]; session: boolean };
type Item = Store["t"]["popiaItem"]["$inferSelect"];
type Action = "open" | "mark" | "record" | "sign" | "reopen";
type Decision = "cleared" | "not_applicable" | "adverse";

function key({ initiative, release }: Release) {
  if (!/^[A-Z][A-Z0-9]*-[0-9]+$/.test(initiative)) throw new UsageError("Invalid initiative");
  if (!/^R[0-9]+$/.test(release)) throw new UsageError("Invalid release");
  return { initiative, release };
}

function role(actor: Actor, ...allowed: Role[]) {
  const found = allowed.find(r => actor.roles.includes(r));
  if (!found || !actor.email.trim()) throw new UsageError("Requires " + allowed.join(" or "));
  return found;
}

function checkId(id: string) {
  if (!ids.includes(id)) throw new UsageError("Unknown POPIA item " + id);
}

export async function checklist(store: Store, rel: Release, lock = false) {
  const { initiative, release } = key(rel);
  const t = store.t.popiaItem;
  const query = store.q.select().from(t).where(and(eq(t.initiative, initiative), eq(t.release, release))).orderBy(t.pop_id);
  // Serialize exact-set marks with signatures, including rows whose marks stay unchanged.
  // SQLite write transactions already begin immediate.
  const rows = lock && store.kind === "postgres"
    ? await (query as unknown as { for(mode: "update"): Promise<Item[]> }).for("update")
    : await query;
  return new Map(rows.map(row => [row.pop_id, row]));
}

export async function openChecklist(store: Store, rel: Release, actor: Actor, at = new Date().toISOString()) {
  const actor_role = role(actor, "pm");
  const rows = ids.map(pop_id => ({ ...key(rel), pop_id }));
  await store.txn("open POPIA checklist", async tx => {
    const inserted = await tx.q.insert(tx.t.popiaItem).values(rows).onConflictDoNothing().returning();
    if (inserted.length !== ids.length) throw new UsageError("Checklist already open");
    await tx.q.insert(tx.t.popiaHistory).values(rows.map(row => ({
      ...row, action: "open", actor: actor.email, actor_role, at,
      payload: JSON.stringify({ discovery: 0, revision: 1 }),
    })));
  });
}

async function edit(store: Store, rel: Release, actor: Actor, actor_role: Role, at: string,
  action: Exclude<Action, "open">, targets: string[], revisions: Record<string, number> | null,
  change: (row: Item, tx: Store) => Promise<Partial<Item> | null>) {
  targets.forEach(checkId);
  await store.txn("POPIA " + action, async tx => {
    const rows = await checklist(tx, rel, true);
    const t = tx.t.popiaItem;
    for (const pop_id of targets) {
      const row = rows.get(pop_id);
      if (!row) throw new UsageError("Checklist not open");
      if (revisions && row.revision !== revisions[pop_id]) throw new UsageError(pop_id + " changed since you read it");
      const fields = await change(row, tx);
      if (!fields) continue;
      const patch = { ...fields, revision: row.revision + 1 };
      await tx.q.update(t).set(patch).where(and(eq(t.initiative, row.initiative), eq(t.release, row.release), eq(t.pop_id, pop_id)));
      await tx.q.insert(tx.t.popiaHistory).values({
        initiative: row.initiative, release: row.release, pop_id, action, actor: actor.email,
        actor_role, at, payload: JSON.stringify(patch),
      });
    }
  });
}

function unsigned(row: Item) {
  if (row.decision !== null) throw new UsageError(row.pop_id + " already signed, reopen it first");
}

export async function markDiscovery(store: Store, rel: Release, popIds: string[], actor: Actor, at = new Date().toISOString(), expected?: Record<string, number>) {
  popIds.forEach(checkId);
  const marked = new Set(popIds);
  await edit(store, rel, actor, role(actor, "pm"), at, "mark", ids, expected ?? null, async row => {
    const discovery = Number(marked.has(row.pop_id));
    if (discovery === row.discovery) return null;
    unsigned(row);
    return { discovery };
  });
}

async function evidenceJson(tx: Store, evidence: string[]) {
  if (!Array.isArray(evidence) || !evidence.every(id => typeof id === "string")) throw new UsageError("Invalid evidence ids");
  if (!evidence.length) return "[]";
  const t = tx.t.item;
  const rows = await tx.q.select({ id: t.id }).from(t).where(inArray(t.id, evidence));
  const present = new Set(rows.map(row => row.id));
  for (const id of evidence) if (!present.has(id)) throw new UsageError("Unknown evidence item " + id);
  return JSON.stringify(evidence);
}

export async function recordItem(store: Store, rel: Release, id: string,
  record: { applicable: boolean; evidence?: string[]; reason?: string }, actor: Actor, expectedRevision: number, at = new Date().toISOString()) {
  await edit(store, rel, actor, role(actor, "pm"), at, "record", [id], { [id]: expectedRevision }, async (row, tx) => {
    unsigned(row);
    const { applicable, evidence = [], reason } = record;
    if (typeof applicable !== "boolean") throw new UsageError("Applicability required");
    if (applicable && !evidence.length) throw new UsageError("Applicable item requires evidence");
    if (!applicable && !reason?.trim()) throw new UsageError("Non-applicable item requires a reason");
    return { applicable: Number(applicable), evidence: await evidenceJson(tx, evidence), reason: reason ?? null,
      recorded_by: actor.email, recorded_at: at };
  });
}

export async function signItem(store: Store, rel: Release, id: string,
  signature: { decision: Decision; exception?: boolean; exceptionEvidence?: string[] }, actor: Actor, expectedRevision: number, at = new Date().toISOString()) {
  const decided_role = role(actor, "io", "deputy_io");
  if (actor.session !== true) throw new UsageError("Signing requires a session");
  await edit(store, rel, actor, decided_role, at, "sign", [id], { [id]: expectedRevision }, async (row, tx) => {
    unsigned(row);
    if (row.applicable === null) throw new UsageError("PM record required");
    if (decided_role === "deputy_io" && row.recorded_by?.trim().toLowerCase() === actor.email.trim().toLowerCase())
      throw new UsageError("Deputy cannot approve their own record");
    const { decision, exception = false, exceptionEvidence = [] } = signature;
    if (decision !== "adverse" && decision !== (row.applicable ? "cleared" : "not_applicable"))
      throw new UsageError("Decision disagrees with applicability");
    if (typeof exception !== "boolean") throw new UsageError("Invalid exception flag");
    if (!exception && exceptionEvidence.length) throw new UsageError("Exception evidence requires an exception");
    if (exception && decision !== "cleared") throw new UsageError("Exception requires cleared decision");
    if (exception && !exceptionEvidence.length) throw new UsageError("Exception requires evidence");
    return { decision, exception: Number(exception), exception_evidence: await evidenceJson(tx, exceptionEvidence),
      decided_by: actor.email, decided_role, decided_at: at };
  });
}

export async function reopenItems(store: Store, rel: Release, revisions: Record<string, number>, reason: string,
  actor: Actor, at = new Date().toISOString()) {
  if (!reason.trim()) throw new UsageError("Reopening requires a reason");
  if (!Object.keys(revisions).length) throw new UsageError("Select items to reopen");
  await edit(store, rel, actor, role(actor, "pm", "io", "deputy_io"), at, "reopen", Object.keys(revisions), revisions,
    async () => ({ decision: null, exception: 0, exception_evidence: "[]", decided_by: null, decided_role: null,
      decided_at: null, reopened_reason: reason }));
}

type Block = { popId: string | null; why: "not_marked" | "pending" | "adverse" | "reopened" | "no_checklist" };

/** Checklist only. Discovery also needs separate staff record approval before collection. */
export async function popiaAllows(store: Store, rel: Release, use: "discovery" | "real") {
  const rows = await checklist(store, rel);
  const blocking: Block[] = [];
  const required = use === "discovery" ? ids.filter(id => rows.get(id)?.discovery) : ids;
  if (rows.size !== ids.length) blocking.push({ popId: null, why: "no_checklist" });
  else if (!required.length) blocking.push({ popId: null, why: "not_marked" });
  else for (const popId of required) {
    const row = rows.get(popId)!;
    if (row.decision === "cleared" || row.decision === "not_applicable") continue;
    blocking.push({ popId, why: row.decision === "adverse" ? "adverse" : row.reopened_reason ? "reopened" : "pending" });
  }
  return { allowed: blocking.length === 0, blocking };
}

export function popiaCheck6(store: Store, rel: Release) {
  return popiaAllows(store, rel, "real");
}
