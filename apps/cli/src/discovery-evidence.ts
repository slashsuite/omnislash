import { createHash } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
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
type Target = { initiative: string; release: string };
type Item = Store["t"]["popiaItem"]["$inferSelect"];
type Entry = Store["t"]["popiaHistory"]["$inferSelect"];
type Declaration = {
  use: string; recipients: string; tools: string;
  additional: "none" | "yes" | "unknown";
  externalIdentifiers: "none" | "yes" | "unknown";
  routine: "none" | "documented" | "uncovered" | "unknown";
  basis?: string;
};
export type Answer = { scope: Declaration } & (
  | { answer: "yes"; information: string; purpose: string; selected: string[] }
  | { answer: "no" | "unsure" | "withdrawn"; reason: string }
);

function exact(value: object, fields: string[]) {
  return typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k));
}
function text(v: unknown): v is string {
  return typeof v === "string" && !v.includes("\0") && /[^\s\u0085]/u.test(v);
}
export function validAnswer(input: Answer) {
  const s = input?.scope;
  if (!s || !exact(s, ["use", "recipients", "tools", "additional", "externalIdentifiers", "routine",
    ...(s.routine === "documented" ? ["basis"] : [])]) ||
    ![s.use, s.recipients, s.tools].every(text) || (s.routine === "documented" && !text(s.basis)) ||
    !["none", "documented", "uncovered", "unknown"].includes(s.routine) ||
    ![s.additional, s.externalIdentifiers].every(v => ["none", "yes", "unknown"].includes(v))) return false;
  if (input.answer === "yes") return exact(input, ["answer", "scope", "information", "purpose", "selected"]) &&
    ![s.additional, s.externalIdentifiers, s.routine].includes("unknown") &&
    text(input.information) && text(input.purpose) && Array.isArray(input.selected) && input.selected.length > 0 &&
    input.selected.length <= ids.length && Object.keys(input.selected).length === input.selected.length &&
    new Set(input.selected).size === input.selected.length && [...input.selected].every(id => ids.includes(id));
  if (!exact(input, ["answer", "scope", "reason"]) || !text(input.reason)) return false;
  if (input.answer === "unsure") return text(/^([^?\r\n]+)\?$/u.exec(input.reason.trim())?.[1]);
  return input.answer === "withdrawn" || (input.answer === "no" && s.additional === "none" &&
    s.externalIdentifiers === "none" && (s.routine === "none" || s.routine === "documented"));
}

function parse(raw: string) {
  try {
    // The writers use JSON.stringify. A duplicate key would disappear during parsing.
    const value = JSON.parse(raw);
    return JSON.stringify(value) === raw ? value : null;
  } catch { return null; }
}

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

type Proof = { mark: number; record: number; approved: boolean; references: string[] };
function proof(row: Item, entries: Entry[]): Proof | null {
  // Timestamps can tie. A missing or duplicate revision makes the mark and approval history ambiguous.
  const ordered = entries.map(e => ({ ...e, patch: parse(e.payload) }));
  if (!ordered.length || ordered.length !== row.revision || ordered.some(e => !Number.isSafeInteger(e.patch?.revision))) return null;
  ordered.sort((a, b) => a.patch.revision - b.patch.revision);
  let mark = 0, discovery = 0, record = 0;
  let signed = false;
  let evidence: string[] = [], exceptions: string[] = [];
  const state: Record<string, unknown> = {
    applicable: null, evidence: "[]", reason: null, recorded_by: null, recorded_at: null,
    decision: null, exception: 0, exception_evidence: "[]", decided_by: null, decided_role: null,
    decided_at: null, reopened_reason: null,
  };
  for (const [index, { action, patch, actor, actor_role, at }] of ordered.entries()) {
    if (patch.revision !== index + 1 || !text(actor) || !text(at) || (index === 0) !== (action === "open")) return null;
    switch (action) {
      case "open":
        if (actor_role !== "pm" || patch.discovery !== 0 || !exact(patch, ["revision", "discovery"])) return null;
        break;
      case "mark":
        if (signed || actor_role !== "pm" || patch.discovery !== 1 - discovery || !exact(patch, ["revision", "discovery"])) return null;
        discovery = patch.discovery;
        mark = patch.revision;
        break;
      case "record":
        if (signed || actor_role !== "pm" || patch.recorded_by !== actor || patch.recorded_at !== at ||
          !exact(patch, ["revision", "applicable", "reason", "evidence", "recorded_by", "recorded_at"])) return null;
        evidence = parse(patch.evidence);
        if (!Array.isArray(evidence) || !evidence.every(text) ||
          (patch.reason !== null && typeof patch.reason !== "string") ||
          (patch.applicable === 1 ? !evidence.length : patch.applicable !== 0 || !patch.reason?.trim())) return null;
        record = patch.revision;
        break;
      case "reopen":
        if (!["pm", "io", "deputy_io"].includes(actor_role) || typeof patch.reopened_reason !== "string" || !patch.reopened_reason.trim() ||
          patch.decision !== null || patch.decided_by !== null || patch.decided_role !== null || patch.decided_at !== null ||
          patch.exception !== 0 || patch.exception_evidence !== "[]" ||
          !exact(patch, ["revision", "decision", "exception", "exception_evidence", "decided_by", "decided_role", "decided_at", "reopened_reason"])) return null;
        record = 0;
        signed = false;
        break;
      case "sign":
        if (signed || !["io", "deputy_io"].includes(actor_role) || patch.decided_role !== actor_role ||
          patch.decided_by !== actor || patch.decided_at !== at ||
          !exact(patch, ["revision", "decision", "exception", "exception_evidence", "decided_by", "decided_role", "decided_at"])) return null;
        exceptions = parse(patch.exception_evidence);
        if (!Array.isArray(exceptions) || !exceptions.every(text) ||
          (patch.exception === 0 ? exceptions.length !== 0 :
            patch.exception !== 1 || !exceptions.length || patch.decision !== "cleared") ||
          !text(state.recorded_by) ||
          (actor_role === "deputy_io" && actor.trim().toLowerCase() === state.recorded_by.trim().toLowerCase()) ||
          (patch.decision !== "adverse" && patch.decision !== (state.applicable === 1 ? "cleared" : "not_applicable"))) return null;
        signed = true;
        break;
      default: return null;
    }
    Object.assign(state, patch);
  }
  if (Object.entries(state).some(([k, v]) => row[k as keyof Item] !== v)) return null;
  // Legacy records used trim(). Only the current approval must satisfy discovery's stricter whitespace check.
  const approved = signed && record > 0 && row.decision !== "adverse" && (row.applicable === 1 || text(row.reason)) &&
    row.recorded_by?.trim().toLowerCase() !== row.decided_by?.trim().toLowerCase();
  return { mark, record, approved, references: approved ? [...evidence, ...exceptions] : [] };
}

export async function discoveryScope(s: Store, { initiative, release }: Target, revision: number, rows: Map<string, Item>, lock = false) {
  const { planningDetail: d, item: i, popiaHistory: h } = s.t;
  const query = s.q.select({ id: i.id, key: d.key, revision: d.revision, title: i.title, state: d.scope_state })
    .from(d).innerJoin(i, eq(i.id, d.item_id))
    .where(and(eq(d.initiative, initiative), eq(d.release, release), eq(d.kind, "scope"))).orderBy(i.id);
  const items = lock && s.kind === "postgres"
    ? await (query as unknown as { for(mode: "update"): Promise<Awaited<typeof query>> }).for("update") : await query;
  const history = await s.q.select().from(h).where(and(eq(h.initiative, initiative), eq(h.release, release)));
  const proofs = new Map<string, Proof>();
  if (rows.size > 0 && rows.size !== ids.length) return null;
  if (history.some(e => !rows.has(e.pop_id))) return null;
  for (const [id, row] of rows) {
    const p = proof(row, history.filter(e => e.pop_id === id));
    if (!ids.includes(id) || !p) return null;
    proofs.set(id, p);
  }
  const marks = ids.map(id => [id, rows.get(id)?.discovery ?? 0, proofs.get(id)?.mark ?? 0]);
  const fingerprint = hash([initiative, release, revision, items, marks]);
  const revisions = Object.fromEntries(ids.map(id => [id, rows.get(id)?.revision ?? 0]));
  return { fingerprint, revisions, proofs, expected: hash([fingerprint, revisions]) };
}

export async function discoveryResult(s: Store, target: Target, checklist?: Map<string, Item>) {
  const { discoveryDecision: d, releaseIntake: a, popiaItem: p } = s.t;
  const { initiative, release } = target;
  const id = initiative + "/" + release;
  const [latest] = await s.q.select().from(d).where(eq(d.release_id, id)).orderBy(desc(d.version)).limit(1);
  if (!latest) return undefined;
  const denied = { allowed: false, collection: false };
  if (latest.answer !== "yes" && latest.answer !== "no") return denied;
  const [request] = await s.q.select({ revision: a.revision }).from(a).where(eq(a.release_id, id));
  if (request?.revision !== latest.request_revision) return denied;
  const rows = checklist ?? new Map((await s.q.select().from(p).where(and(eq(p.initiative, initiative),
    eq(p.release, release)))).map(row => [row.pop_id, row]));
  const current = await discoveryScope(s, target, request.revision, rows);
  const envelope = parse(latest.scope);
  if (!current || envelope?.format !== 1 || envelope.fingerprint !== current.fingerprint ||
    !exact(envelope, ["format", "fingerprint", "scope", "revisions"])) return denied;
  const { scope, revisions } = envelope;
  const marked = [...rows.values()].filter(r => r.discovery);
  if (marked.some(r => r.decision === "adverse" || (r.reopened_reason && !r.decision))) return denied;
  if (latest.answer === "no") return {
    allowed: validAnswer({ answer: "no", reason: latest.reason!, scope }) && revisions === null, collection: false,
  };
  const selected: string[] = parse(latest.selected_ids!);
  if (!validAnswer({ answer: "yes", information: latest.information!, purpose: latest.purpose!, selected, scope }) ||
    !revisions || !exact(revisions, selected) || rows.size !== ids.length) return denied;
  const approved = (key: string) => current.proofs.get(key)!.approved;
  const allowed = selected.every(key => Number.isSafeInteger(revisions[key]) && revisions[key] >= 0 &&
    current.proofs.get(key)!.record > revisions[key] && approved(key)) && marked.every(r => approved(r.pop_id));
  if (!allowed) return denied;
  const required = [...selected, ...marked.map(r => r.pop_id)];
  const references = new Set(required.flatMap(key => current.proofs.get(key)!.references));
  if (references.size) {
    const i = s.t.item;
    const query = s.q.select({ id: i.id }).from(i).where(inArray(i.id, [...references])).orderBy(i.id);
    const found = s.kind === "postgres"
      ? await (query as unknown as { for(mode: "key share"): Promise<Awaited<typeof query>> }).for("key share") : await query;
    if (found.length !== references.size) return denied;
  }
  return { allowed, collection: marked.length > 0 };
}
