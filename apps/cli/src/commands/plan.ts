import { jasperWrite, type WriteCaller } from "../jasper-write.ts";
import { and, eq, getTableColumns, sql, type SQL } from "drizzle-orm";
import type { Ctx } from "../ctx.ts";
import type { planningDetail } from "../db/schema.ts";
import type { Store } from "../db/store.ts";
import { recordDecision } from "../decisions.ts";
import { UsageError } from "../errors.ts";
import { createItem, setPlanningTitle, setStatus } from "../items.ts";
import { print } from "../output.ts";
import { getProject, inferProjectSpec } from "../project.ts";
import { resolveItemId } from "../refs.ts";

const prefixes = { action: "A", question: "Q", risk: "RK", scope: "S", requirement: "F", criterion: "AC", decision: "D", signoff: "SO" };
type Kind = keyof typeof prefixes;
type Detail = typeof planningDetail.$inferSelect;
type Plan = Detail & { id: string; ref: string | null; title: string; project: string | null; status: string };
type Input = Record<string, unknown>;

function required(value: unknown, name: string, format?: RegExp): string {
  if (typeof value !== "string" || !value.trim() || (format && !format.test(value.trim()))) {
    throw new UsageError(`missing or invalid ${name}: ${String(value)}`);
  }
  return value.trim();
}

function kindOf(value: unknown): Kind {
  const kind = required(value, "kind");
  if (!Object.hasOwn(prefixes, kind)) throw new UsageError(`unknown planning kind '${kind}'`);
  return kind as Kind;
}

const initiativePattern = /^[A-Z][A-Z0-9]*-[0-9]+$/;
const releasePattern = /^R[0-9]+$/;

async function rows(s: Store, where: SQL | undefined): Promise<Plan[]> {
  const { item: i, planningDetail: d } = s.t;
  return s.q.select({ ...getTableColumns(d), id: i.id, ref: i.ref, title: i.title, status: i.status, project: i.project_id })
    .from(d).innerJoin(i, eq(i.id, d.item_id)).where(where);
}

export async function planRead(s: Store, id: string): Promise<Plan> {
  const d = s.t.planningDetail;
  const pair = /^([^:]+):([^:]+)$/.exec(id);
  const where = pair ? and(eq(d.initiative, pair[1]!), eq(d.key, pair[2]!)) : eq(d.item_id, await resolveItemId(s, id) ?? "");
  const [row] = await rows(s, where);
  if (!row) throw new UsageError(`no planning item '${id}'`);
  return row;
}

const numberOf = (key: string) => Number(key.replace(/^[A-Z]+/, ""));

export async function planList(s: Store, input: Input): Promise<Plan[]> {
  const d = s.t.planningDetail;
  for (const field of Object.keys(input)) {
    if (!["initiative", "release", "kind", "open"].includes(field)) throw new UsageError(`plan list does not take --${field}`);
  }
  const result = await rows(s, and(
    eq(d.initiative, required(input.initiative, "--initiative", initiativePattern)),
    input.release === undefined ? undefined : eq(d.release, required(input.release, "--release", releasePattern)),
    input.kind === undefined ? undefined : eq(d.kind, kindOf(input.kind)),
    input.open ? eq(s.t.item.status, "open") : undefined,
  ));
  return result.sort((a, b) => a.kind.localeCompare(b.kind) || numberOf(a.key) - numberOf(b.key));
}

const specific: Record<Kind, string[]> = {
  question: ["blocking", "test"], risk: ["blocking"], action: [], scope: ["scope_state"],
  requirement: ["priority", "scope", "step", "scope_state"], criterion: ["covers"], decision: [], signoff: [],
};
const clearable = { owner: "owner", due: "due", scope: "scope_key", step: "step", test: "test_key", scope_state: "scope_state" } as const;

async function changes(s: Store, initiative: string, kind: Kind, input: Input, adding: boolean) {
  const allowed = ["title", "release", "owner", "due", ...specific[kind],
    ...(adding ? ["project", "initiative", "key", "kind"] : ["clear"])];
  for (const field of Object.keys(input)) {
    if (!allowed.includes(field)) throw new UsageError(`cannot set --${field} on ${kind}`);
  }
  const patch: Partial<Detail> = {};
  if (input.clear !== undefined) {
    if (!Array.isArray(input.clear)) throw new UsageError("--clear requires field names");
    for (const field of input.clear) {
      if (typeof field !== "string" || !Object.hasOwn(clearable, field) || !allowed.includes(field) || field in input) {
        throw new UsageError(`cannot clear ${field} on ${kind}`);
      }
      patch[clearable[field as keyof typeof clearable]] = null;
    }
  }
  if (input.release !== undefined) patch.release = required(input.release, "--release", releasePattern);
  if (input.owner !== undefined) patch.owner = required(input.owner, "--owner");
  if (input.due !== undefined) {
    const date = required(input.due, "--due", /^\d{4}-\d\d-\d\d$/);
    if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new UsageError("invalid --due date");
    patch.due = date;
  }
  if (input.blocking !== undefined) {
    if (typeof input.blocking !== "boolean") throw new UsageError("--blocking must be boolean");
    patch.blocking = Number(input.blocking);
  } else if (adding && (kind === "question" || kind === "risk")) patch.blocking = 1;
  if (input.scope_state !== undefined) {
    patch.scope_state = kind === "scope"
      ? required(input.scope_state, "scope status", /^(in|out|proposed)$/)
      : required(input.scope_state, "requirement status", /^(proposed|to_confirm|confirmed)$/);
  }
  if (input.priority !== undefined || (adding && kind === "requirement")) {
    patch.priority = required(input.priority, "--priority", /^(must|should|could)$/);
  }
  if (input.step !== undefined) {
    const n = input.step;
    if (!["string", "number"].includes(typeof n) || !/^[1-9]\d*$/.test(String(n)) || Number(n) > 2147483647) throw new UsageError("invalid --step");
    patch.step = Number(n);
  }
  for (const [field, column, target] of [["covers", "covers", "requirement"], ["test", "test_key", "criterion"], ["scope", "scope_key", "scope"]] as const) {
    if (input[field] === undefined && !(adding && kind === "criterion" && field === "covers")) continue;
    const key = required(input[field], "--" + field);
    const d = s.t.planningDetail;
    const [match] = await s.q.select({ kind: d.kind }).from(d).where(and(eq(d.initiative, initiative), eq(d.key, key)));
    if (match?.kind !== target) throw new UsageError(`${key} is not a ${target} in ${initiative}`);
    patch[column] = key;
  }
  return patch;
}

async function recordScopeChange(s: Store, row: Plan, before?: Plan) {
  if (row.kind === "scope" && (!before || row.title !== before.title || row.scope_state !== before.scope_state)) {
    await s.q.insert(s.t.event).values({
      source: "jasper", type: "scope.changed", ts: new Date().toISOString(), item_id: row.id,
      payload: JSON.stringify({ release: row.initiative + "/" + row.release, key: row.key, revision: row.revision }),
    });
  }
  return row;
}

export function planAdd(store: Store, input: Input) {
  return store.txn("add planning item", async (s) => {
    const kind = kindOf(input.kind);
    const title = required(input.title, "title");
    const initiative = required(input.initiative, "--initiative", initiativePattern);
    const release = required(input.release, "--release", releasePattern);
    const project = await getProject(s, required(input.project, "--project"));
    if (!project) throw new UsageError(`unknown project '${String(input.project)}'`);
    const { planningDetail: d, item: i } = s.t;
    // No initiative row exists to lock on the first add. SQLite already serializes writers.
    if (s.kind === "postgres") {
      await s.q.select({ lock: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))` })
        .from(s.t.project).where(eq(s.t.project.id, project.id));
    }
    const existing = await s.q.select({ key: d.key, kind: d.kind, project: i.project_id })
      .from(d).innerJoin(i, eq(i.id, d.item_id)).where(eq(d.initiative, initiative));
    const conflict = existing.find(row => row.project !== project.id);
    if (conflict) throw new UsageError(`${initiative} belongs to project ${conflict.project}`);
    const prefix = prefixes[kind];
    const next = existing.reduce((n, row) => row.kind === kind ? Math.max(n, numberOf(row.key) + 1) : n, 1);
    const key = input.key === undefined ? prefix + next : required(input.key, "--key", new RegExp("^" + prefix + "[1-9][0-9]*$"));
    if (!Number.isSafeInteger(numberOf(key))) throw new UsageError(`invalid key ${key}`);
    if (existing.some(row => row.key === key)) throw new UsageError(`${initiative} already has ${key}`);
    const patch = await changes(s, initiative, kind, input, true);
    const id = await createItem(s, { type: "planning", title, projectId: project.id }, { ...patch, initiative, kind, release, key });
    return recordScopeChange(s, await planRead(s, id));
  });
}

// Writes must use the same identifier as the moving-project guard.
async function writablePlan(s: Store, id: string, action: string, expect: unknown) {
  if (id.includes(":")) throw new UsageError("use an item id or ref for planning writes");
  const row = await planRead(s, id);
  if (expect === undefined) throw new UsageError(`plan ${action} requires --expect <revision> (the revision ob plan show prints)`);
  if ((typeof expect !== "string" && typeof expect !== "number") || !/^[1-9]\d*$/.test(String(expect)) || !Number.isSafeInteger(Number(expect))) {
    throw new UsageError("invalid --expect: use a whole revision from 1");
  }
  const d = s.t.planningDetail;
  // A scope move can enter a release whose review currently has no rows to lock.
  if (s.kind === "postgres" && row.kind === "scope") {
    await s.q.select({ lock: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${row.initiative}))` })
      .from(d).where(eq(d.item_id, row.id));
  }
  const revision = Number(expect);
  // Never apply a future expectation to status read before a concurrent commit.
  const [saved] = revision === row.revision ? await s.q.update(d)
    .set({ revision: sql`${d.revision} + 1` })
    .where(and(eq(d.item_id, row.id), eq(d.revision, revision))).returning({ revision: d.revision }) : [];
  if (!saved) {
    const current = revision === row.revision ? await planRead(s, row.id) : row;
    throw new UsageError(`${row.initiative}:${row.key} changed since you read it (revision ${current.revision}, you expected ${revision}); read it again with ob plan show`);
  }
  return row;
}

export function planSet(store: Store, id: string, { expect, ...input }: Input) {
  return store.txn("edit planning item", async (s) => {
    const row = await writablePlan(s, id, "set", expect);
    const patch = await changes(s, row.initiative, kindOf(row.kind), input, false);
    if (input.title !== undefined) await setPlanningTitle(s, row.id, required(input.title, "title"));
    else if (!Object.keys(patch).length) throw new UsageError("plan set needs a field to change");
    const d = s.t.planningDetail;
    if (Object.keys(patch).length) await s.q.update(d).set(patch).where(eq(d.item_id, row.id));
    return recordScopeChange(s, await planRead(s, row.id), row);
  });
}

function move(store: Store, id: string, action: "resolve" | "reopen", input: Input, actor?: string) {
  return store.txn("change planning status", async (s) => {
    const row = await writablePlan(s, id, action, input.expect);
    const resolution = action === "resolve" && (row.kind !== "action" || input.resolution !== undefined)
      ? required(input.resolution, "--resolution") : null;
    if (!["question", "risk", "action"].includes(row.kind)) throw new UsageError("only questions, risks and actions can be resolved or reopened");
    const to = action === "resolve" ? "closed" : "open";
    if (row.status === to) throw new UsageError(`${row.key} is already ${to}`);
    await setStatus(s, row.id, row.status, to);
    const d = s.t.planningDetail;
    await s.q.update(d).set({ resolution }).where(eq(d.item_id, row.id));
    await recordDecision(s, row.id, row.status, to, { actor, extra: { resolution } });
    return planRead(s, row.id);
  });
}

export async function planResolve(s: Store, id: string, input: Input, actor?: string) {
  return move(s, id, "resolve", input, actor);
}

export function planReopen(s: Store, id: string, input: Input, actor?: string) {
  return move(s, id, "reopen", input, actor);
}

interface Plans {
  add(input: Input): Promise<Plan>;
  list(input: Input): Promise<Plan[]>;
  show(id: string): Promise<Plan>;
  set(id: string, input: Input): Promise<Plan>;
  resolve(id: string, input: Input): Promise<Plan>;
  reopen(id: string, input: Input): Promise<Plan>;
}

export function localPlans(s: Store, caller: WriteCaller): Plans {
  function update(action: "set" | "resolve" | "reopen", id: string, input: Input) {
    return jasperWrite(s, {}, caller, {
      name: `plan.${action}`,
      identifier: { value: id, fallback: `planning:${action}` },
      target: async () => `planning:${(await planRead(s, id)).id}`,
      texts: input,
    }, tx => ({ set: planSet, resolve: planResolve, reopen: planReopen })[action](tx, id, input));
  }
  return {
    add: input => jasperWrite(s, {}, caller, { name: "plan.add", target: "planning:add", texts: input }, tx => planAdd(tx, input)),
    list: input => planList(s, input),
    show: id => planRead(s, id),
    set: (id, input) => update("set", id, input),
    resolve: (id, input) => update("resolve", id, input),
    reopen: (id, input) => update("reopen", id, input),
  };
}

export async function cmdPlan(ctx: Pick<Ctx, "args" | "flags" | "mode"> & { cwd?: string }, plans: Plans) {
  const [action, arg, ...rest] = ctx.args;
  const flags: Input = { ...ctx.flags };
  const input: Input = {};
  for (const field of ["initiative", "release", "kind", "key", "priority", "scope", "step", "covers", "test", "due", "owner", "title", "clear", "open", "project", "resolution", "expect"]) {
    if (flags[field] !== undefined) input[field] = flags[field];
  }
  if (flags.blocking && flags["no-blocking"]) throw new UsageError("choose --blocking or --no-blocking");
  if (flags.blocking || flags["no-blocking"]) input.blocking = !!flags.blocking;
  if (flags.in && flags.out) throw new UsageError("choose --in or --out");
  if (flags.in || flags.out) input.scope_state = flags.in ? "in" : "out";
  let result: Plan | Plan[];
  if (action === "add") {
    input.project ??= inferProjectSpec(ctx.cwd ?? process.cwd())?.name;
    result = await plans.add({ ...input, kind: required(arg, "kind"), title: rest.join(" ") });
  } else if (action === "list") result = await plans.list(input);
  else {
    const id = required(arg, "id");
    if (action === "show") result = await plans.show(id);
    else if (action === "set") result = await plans.set(id, input);
    else if (action === "resolve") result = await plans.resolve(id, input);
    else if (action === "reopen") result = await plans.reopen(id, input);
    else throw new UsageError("usage: ob plan add|list|show|set|resolve|reopen");
  }
  if (ctx.mode === "json") return print(JSON.stringify(result, null, 2));
  const items = Array.isArray(result) ? result : [result];
  if (ctx.mode === "quiet") return print(items.map(r => r.ref ?? r.id).join("\n"));
  if (action === "show") return print(Object.entries(result).filter(([, v]) => v !== null).map(([k, v]) => k + ": " + v).join("\n"));
  print(items.map(r => `${r.ref ?? r.id}  ${r.initiative}:${r.key}  ${r.release}  ${r.kind}  ${r.status}  ${r.title}`).join("\n"));
}
