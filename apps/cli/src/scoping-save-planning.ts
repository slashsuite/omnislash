import type { Store } from "./db/store.ts";
import type { StaffDirectory } from "./staff.ts";
import { planAdd, planList, planReopen, planResolve, planSet } from "./commands/plan.ts";
import { AppError, UsageError } from "./errors.ts";
import { refusalMessage } from "./sensitive-check.ts";
import { jasperWrite } from "./jasper-write.ts";
import { ensureTracker, trackerId, trackerSetup, scopingAccess, ScopingAccessError, type ScopingInput } from "./scoping-plan.ts";

export type SaveResult = { error?: string; stale?: boolean };

export async function scopingWrite(s: Store, directory: StaffDirectory,
  session: { person: { personId: number; staff: unknown }; smoke: boolean } | null,
  data: ScopingInput, added?: (key: string) => void): Promise<SaveResult> {
  if (!session?.person.staff || session.smoke) return { error: "Sign in as the assigned PM." };
  try {
    const row = await saveScoping(s, directory, session.person.personId, data);
    if (!data.id) added?.(row.key);
    return {};
  } catch (error) {
    // Plan validation errors can include submitted text. Only return fixed messages.
    if (!(error instanceof UsageError || error instanceof AppError)) {
      console.error("Unexpected failure saving Jasper Scoping");
      return { error: "Could not confirm the save. Reload Scoping before trying again.", stale: true };
    }
    if (error instanceof ScopingAccessError) return { error: error.message, stale: true };
    const message = error.message;
    for (const kind of ["ID number", "payment card", "IBAN", "bank account"] as const) {
      if (message === refusalMessage(kind)) return { error: message };
    }
    if (message.startsWith("held for")) return { error: "Input held for review. Nothing was saved." };
    if (message.startsWith("This record changed") || message.includes("changed since you read") ||
      (data.resolution !== undefined && message.includes("is already closed")) ||
      (data.open !== undefined && /is already (open|closed)$/.test(message)))
      return { error: "This record changed. Reload Scoping before editing again.", stale: true };
    if (message.startsWith("Choose a linked")) return { error: "Choose a linked record from this release." };
    if (data.kind === "risk" && data.resolution !== undefined) return { error: "Write how the risk was resolved, then try again." };
    if (data.kind === "question" && data.resolution !== undefined) return { error: "Write an answer, then try again." };
    switch (data.kind) {
      case "scope":
        return { error: "Check the title and status, then save again." };
      case "requirement":
        return { error: "Check the title, owner, due date, priority, scope item and step, then save again." };
      case "criterion":
        return { error: "Check the title, owner, due date and requirement, then save again." };
      case "question":
        return { error: "Check the title, owner, due date and linked test, then save again." };
      default:
        return { error: "Check the title, owner and due date, then save again." };
    }
  }
}

const fieldsByKind = {
  scope: ["scope_state"], requirement: ["priority", "scope", "step", "scope_state"],
  criterion: ["covers"], question: ["blocking", "test"], risk: ["blocking"], action: [], decision: [], signoff: [],
};
const links = { scope: "scope", covers: "requirement", test: "criterion" };
const stale = "This record changed. Reload Scoping and try again.";

export async function saveScoping(db: Store, directory: StaffDirectory, personId: number, data: ScopingInput) {
  const { initiative, release, kind, id, expect, fields, resolution, open } = data;
  const resolvable = kind === "question" || kind === "risk";
  const canToggle = kind === "action" || (resolvable && open === true);
  const invalid = new UsageError("Invalid Scoping fields.");
  if (Object.keys(data).some(k => !["initiative", "release", "workspace", "kind", "id", "expect", "fields", "resolution", "open"].includes(k)) ||
    typeof initiative !== "string" || typeof release !== "string" || typeof kind !== "string" ||
    !Object.hasOwn(fieldsByKind, kind) || !fields || typeof fields !== "object" || Array.isArray(fields) ||
    (Object.hasOwn(data, "open") && (resolution !== undefined || !canToggle || !id || typeof open !== "boolean" || Object.keys(fields).length > 0)) ||
    (Object.hasOwn(data, "resolution") && (!resolvable || !id || typeof resolution !== "string" || Object.keys(fields).length > 0)) ||
    (id === undefined ? expect !== undefined || !fields.title :
      typeof id !== "string" || !id || !Number.isSafeInteger(expect) || Number(expect) < 1)) throw invalid;
  const allowed = [...fieldsByKind[kind as keyof typeof fieldsByKind]];
  allowed.push("title");
  if (kind !== "scope") allowed.push("owner", "due");
  const patch: Record<string, unknown> = {};
  const clear: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.includes(key) || typeof value !== (key === "blocking" ? "boolean" : "string")) throw invalid;
    if (value === "" && ["owner", "due", "step", "test", "scope", "scope_state"].includes(key)) {
      if (id) clear.push(key);
    } else patch[key] = value;
  }
  if (clear.length) patch.clear = clear;
  async function check(s: Store, lock: boolean) {
    const access = await scopingAccess(s, directory, personId, data, lock);
    if (access.error) throw new ScopingAccessError(access.error);
    const rows = await planList(s, { initiative, release });
    const row = rows.find(x => x.id === id);
    if (id && (!row || row.kind !== kind || row.revision !== expect)) throw new UsageError(stale);
    const previous: Record<string, string | null | undefined> = { scope: row?.scope_key, covers: row?.covers, test: row?.test_key };
    for (const [field, target] of Object.entries(links)) {
      const link = clear.includes(field) ? null : patch[field] ?? previous[field];
      if (link != null && !rows.some(x => x.key === link && x.kind === target))
        throw new UsageError("Choose a linked record from this release.");
    }
    return access.project;
  }
  const project = await check(db, false);
  async function recheck(s: Store) {
    if (await check(s, true) !== project) throw new UsageError(stale);
  }
  return jasperWrite(db, { directory }, { personId }, {
    name: open === true ? "plan.reopen" : open === false || resolution !== undefined ? "plan.resolve" : id ? "plan.set" : "plan.add", target: `planning:${initiative}/${release}:${id ?? kind}`,
    texts: resolution !== undefined ? { resolution } : patch, checkScreening: recheck,
  }, async (s, stamp) => {
    await recheck(s);
    if (!id && project === trackerId(data.workspace)) await ensureTracker(s, data.workspace);
    const row = id && open === true ? await planReopen(s, id, { expect }, stamp.by) :
      id && (open === false || resolution !== undefined) ? await planResolve(s, id, { expect, resolution }, stamp.by) :
      id ? await planSet(s, id, { ...patch, expect }) :
      await planAdd(s, { ...patch, kind, initiative, release, project });
    // A Postgres row lock cannot prevent a new name match between validation and planAdd.
    if (!id && row.project !== project) throw new ScopingAccessError(trackerSetup);
    return { id: row.id, key: row.key, revision: row.revision };
  });
}

export async function editableRecords(s: Store, initiative: string, release: string) {
  const rows = await planList(s, { initiative, release });
  return rows.filter(x => ["scope", "requirement", "criterion", "question", "action", "risk", "decision", "signoff"].includes(x.kind))
    .map(x => {
      const fields: Record<string, string | boolean> = { owner: x.owner ?? "", due: x.due ?? "" };
      if (x.kind === "scope") fields.scope_state = x.scope_state ?? "";
      if (x.kind === "requirement") Object.assign(fields, { scope_state: x.scope_state ?? "", priority: x.priority ?? "", scope: x.scope_key ?? "", step: String(x.step ?? "") });
      if (x.kind === "criterion") fields.covers = x.covers ?? "";
      if (x.kind === "question") fields.test = x.test_key ?? "";
      if (x.kind === "question" || x.kind === "risk") fields.blocking = x.blocking === 1;
      return { id: x.id, key: x.key, kind: x.kind, revision: x.revision, title: x.title, fields };
    });
}
