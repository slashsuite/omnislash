import { and, eq, getTableColumns, max } from "drizzle-orm";
import { nowIso } from "./db.ts";
import type { Store } from "./db/store.ts";
import { AppError, UsageError } from "./errors.ts";
import { isUniqueViolation } from "./scheduled-jobs.ts";

export const RELEASE_STAGES: Record<number, string> = {
  1: "Intake", 2: "Current process", 3: "Scoping", 4: "Scoped gate",
  5: "Steering", 6: "Build and accept", 7: "Live and review",
};

type Release = Store["t"]["initiativeRelease"]["$inferSelect"];
type Workspace = Store["t"]["initiative"]["$inferSelect"]["workspace"];
type State = Release["state"];

function validStage(stage: number) {
  return Number.isInteger(stage) && stage >= 1 && stage <= 7;
}

async function allocate<T>(s: Store, label: string, insert: (tx: Store) => Promise<T>, explicit?: { key: string; workspace: Workspace; seq: number }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await s.txn(label, insert);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (explicit) {
        const i = s.t.initiative;
        const [owner] = await s.q.select({ key: i.key }).from(i).where(and(eq(i.workspace, explicit.workspace), eq(i.seq, explicit.seq)));
        throw new AppError(`cannot create ${explicit.key}: sequence already belongs to ${owner?.key ?? explicit.key}`);
      }
    }
  }
  throw new AppError(`${label} allocation kept racing after 3 attempts`);
}

export async function createInitiative(s: Store, { title, business, key, workspace = "live" }: {
  title: string; business: string; key?: string; workspace?: Workspace;
}) {
  if (workspace !== "live" && workspace !== "test") throw new AppError(`invalid workspace ${String(workspace)}`);
  const prefix = workspace === "live" ? "PRJ" : "TEST";
  if (key !== undefined && !new RegExp(`^${prefix}-[0-9]+$`).test(key)) {
    throw new AppError(`invalid initiative key ${key}`);
  }
  const explicit = key === undefined ? undefined : { key, workspace, seq: Number(key.slice(prefix.length + 1)) };
  return allocate(s, "initiative", async ({ q, t: { initiative: i } }) => {
    const seq = explicit?.seq ?? ((await q.select({ n: max(i.seq) }).from(i).where(eq(i.workspace, workspace)))[0]?.n ?? 0) + 1;
    if (seq > 2147483647) throw new AppError(`invalid initiative key ${key ?? seq}`);
    const [row] = await q.insert(i).values({
      key: key ?? `${prefix}-${seq}`, workspace, seq, title, business, created_at: nowIso(),
    }).returning();
    return row!;
  }, explicit);
}

export function openRelease(s: Store, initiativeKey: string, { stage = 1, at = nowIso() }: { stage?: number; at?: string } = {}) {
  return allocate(s, `release for ${initiativeKey}`, async ({ q, t: { initiative: i, initiativeRelease: r } }) => {
    if (!validStage(stage)) throw new AppError(`invalid stage ${stage} for ${initiativeKey}`);
    const [owner] = await q.select({ key: i.key }).from(i).where(eq(i.key, initiativeKey));
    if (!owner) throw new AppError(`unknown initiative ${initiativeKey}`);
    const [last] = await q.select({ n: max(r.seq) }).from(r).where(eq(r.initiative_key, initiativeKey));
    const seq = (last?.n ?? 0) + 1;
    const [row] = await q.insert(r).values({
      id: `${initiativeKey}/R${seq}`, initiative_key: initiativeKey, seq, stage, state: "active",
      opened_at: at, stage_entered_at: at,
    }).returning();
    return row!;
  });
}

// Guard both fields because the stage determines whether closing needs a reason.
async function change(s: Store, id: string, target: number | string, patch: (row: Release) => Partial<Release> | undefined) {
  const r = s.t.initiativeRelease;
  const [row] = await s.q.select().from(r).where(eq(r.id, id));
  if (!row) throw new AppError(`unknown release ${id}`);
  const values = patch(row);
  const message = `${id} at stage ${row.stage} (${row.state}) cannot move to ${target}`;
  if (!values) throw new AppError(message);
  const [updated] = await s.q.update(r).set(values).where(and(
    eq(r.id, id), eq(r.state, row.state), eq(r.stage, row.stage),
  )).returning();
  if (!updated) throw new AppError(`${message} because another writer moved it first`);
  return updated;
}

export function moveRelease(s: Store, id: string, { fromStage, toStage, at = nowIso() }: {
  fromStage: number; toStage: number; at?: string;
}) {
  return change(s, id, toStage, (row) => {
    if (row.state !== "active" || row.stage !== fromStage || fromStage === toStage || !validStage(toStage)) return;
    return { stage: toStage, stage_entered_at: at };
  });
}

export function setReleaseState(s: Store, id: string, { from, to, reason, at = nowIso() }: {
  from: State; to: State; reason?: string; at?: string;
}) {
  return change(s, id, to, (row) => {
    if (row.state !== from || from === "closed" || from === to) return;
    if (to === "closed") {
      if (row.stage <= 5 && !reason?.trim()) throw new AppError(`${id} (${from}) needs a reason to be closed at stage ${row.stage}`);
      return { state: to, close_reason: reason?.trim() || null, closed_at: at };
    }
    if (to === "active" || to === "paused") return { state: to };
  });
}

export type RegisterFilter = { workspace?: Workspace | undefined; stage?: number | undefined; state?: string | undefined; limit?: number | undefined };

export async function releaseRegister(s: Store, { workspace = "live", stage, state, limit }: RegisterFilter = {}) {
  if (stage !== undefined && !validStage(stage)) throw new UsageError("stage must be 1 to 7");
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new UsageError("limit must be a positive integer");
  if (state !== undefined && state !== "active" && state !== "paused" && state !== "closed") {
    throw new UsageError("status must be active, paused or closed");
  }
  const { initiative: i, initiativeRelease: r } = s.t;
  const rows = await s.q.select({ ...getTableColumns(r), title: i.title, business: i.business, workspace: i.workspace })
    .from(r).innerJoin(i, eq(r.initiative_key, i.key))
    .where(and(eq(i.workspace, workspace), stage === undefined ? undefined : eq(r.stage, stage), state === undefined ? undefined : eq(r.state, state)))
    .orderBy(eq(r.state, "closed"), r.stage, r.stage_entered_at, i.seq, r.seq);
  const byState = { active: 0, paused: 0, closed: 0 };
  const byStage: Record<number, number> = Object.fromEntries(Object.keys(RELEASE_STAGES).map((n) => [n, 0]));
  const initiatives = new Set<string>();
  const names = new Set<string>();
  for (const row of rows) {
    initiatives.add(row.initiative_key);
    names.add(row.business);
    byState[row.state]++;
    if (row.state === "active") byStage[row.stage] = byStage[row.stage]! + 1;
  }
  const counts = { initiatives: initiatives.size, byState, byStage, businesses: { count: names.size, names: [...names].sort() } };
  return { rows: rows.slice(0, limit), total: rows.length, counts };
}

export function showingLine(shown: number, total: number) {
  return shown < total ? `showing ${shown} of ${total}` : "";
}
