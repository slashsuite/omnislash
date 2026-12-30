import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { and, eq, lte, or, sql } from "drizzle-orm";
import { writeChannel } from "./write-channel.ts";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { recordEventFor } from "./events.ts";
import { checkContent, refusalMessage } from "./sensitive-check.ts";

type Db = Database | Store;
export type HoldActor = { by: string; roles: readonly ("pm" | "io" | "deputy_io")[]; session: boolean };
type Trail = { id: string; target: string; kind: string };

export function holdExpiry(heldAt: string) {
  // South Africa stays at UTC+2. Count public holidays as weekdays to err toward early deletion.
  const offset = 2 * 3600000;
  const local = new Date(Date.parse(heldAt) + offset);
  for (let left = 5; left > 0;) {
    local.setUTCDate(local.getUTCDate() + 1);
    if (local.getUTCDay() % 6 !== 0) left--;
  }
  return new Date(local.getTime() - offset).toISOString();
}

function audit(s: Store, ts: string, actor: string, action: string, { id, target, kind }: Trail) {
  return recordEventFor(s, {
    ts,
    source: "held_input",
    type: `held_input.${action}`,
    actor,
    payload: { id, target, kind, via: action === "held" ? writeChannel.getStore() : undefined },
  });
}

type ExpiryScope = "all" | { id: string } | { target: string };

function matchesTarget(h: Store["t"]["heldInput"], target: string) {
  const prefix = target + ":";
  return or(eq(h.target, target), sql`substr(${h.target}, 1, length(${prefix})) = ${prefix}`);
}

export function purgeExpiredHolds(db: Db, now: string) {
  return expireHolds(db, now, "all");
}

function expireHolds(db: Db, now: string, scope: ExpiryScope) {
  return asStore(db).txn("expire holds", async (s) => {
    const h = s.t.heldInput;
    const filter = scope === "all" ? undefined : "id" in scope ? eq(h.id, scope.id) : matchesTarget(h, scope.target);
    const rows = await s.q
      .update(h)
      .set({ state: "purged", body: null, decided_by: "expiry", decided_at: now })
      .where(and(eq(h.state, "held"), lte(h.expires_at, now), filter))
      .returning({ id: h.id, target: h.target, kind: h.kind });
    for (const row of rows) await audit(s, now, "expiry", "expired", row);
    return rows.length;
  });
}

// Commit expiry independently so a later refusal cannot restore an expired body.
async function afterExpiry<T>(db: Db, scope: ExpiryScope, name: string, run: (s: Store) => Promise<T>) {
  const store = asStore(db);
  await expireHolds(store, nowIso(), scope);
  return store.txn(name, run);
}

// target is built from trusted record keys, never from the submitted text.
export function screenInput(db: Db, { text, target, by }: { text: string; target: string; by: string },
  checkEligibility?: (s: Store) => Promise<void>) {
  return afterExpiry(db, { target }, "screen input", async (s) => {
    await checkEligibility?.(s);
    const finding = checkContent(text);
    if (finding.verdict === "pass") return finding;
    const ts = nowIso();
    const { kind } = finding;
    if (finding.verdict === "refuse") {
      await recordEventFor(s, {
        ts,
        source: "held_input",
        type: "content.refused",
        actor: by,
        payload: { target, kind, via: writeChannel.getStore() },
      });
      return finding;
    }
    const id = randomBytes(16).toString("base64url");
    await s.q
      .insert(s.t.heldInput)
      .values({ id, target, kind, body: text, state: "held", held_by: by, held_at: ts, expires_at: holdExpiry(ts) });
    await audit(s, ts, by, "held", { id, target, kind });
    return { verdict: "hold", holdId: id } as const;
  });
}

function authorize(actor: HoldActor, action: "list" | "read" | "decide") {
  const officer = actor.roles.includes("io") || actor.roles.includes("deputy_io");
  if (!officer && (action === "decide" || !actor.roles.includes("pm"))) throw new AppError("Hold role required");
  if (action !== "list" && !actor.session) throw new AppError("Session required");
}

/** Check the record and its field targets without reading held content. */
export function hasOpenHold(store: Store, target: string) {
  return afterExpiry(store, { target }, "check open hold", async s => {
    const h = s.t.heldInput;
    const [match] = await s.q.select({ found: sql`1` }).from(h).where(and(
      eq(h.state, "held"),
      matchesTarget(h, target),
    )).limit(1);
    return !!match;
  });
}

export async function listHolds(db: Db, actor: HoldActor) {
  authorize(actor, "list");
  return afterExpiry(db, "all", "list holds", async (s) => {
    const h = s.t.heldInput;
    return await s.q
      .select({
        id: h.id,
        target: h.target,
        kind: h.kind,
        state: h.state,
        held_at: h.held_at,
        expires_at: h.expires_at,
      })
      .from(h)
      .where(eq(h.state, "held"));
  });
}

export function readHold(db: Db, id: string, actor: HoldActor) {
  return afterExpiry(db, { id }, "read hold", async (s) => {
    authorize(actor, "read");
    const h = s.t.heldInput;
    const [row] = await s.q.select().from(h).where(eq(h.id, id));
    if (!row) throw new AppError("Unknown hold");
    if (row.state !== "held") throw new AppError("Input no longer held");
    return row;
  });
}

// Apply must use only this transaction's store. A failed release can be retried.
type Apply = (text: string, target: string, s: Store) => Promise<void>;

function decide(db: Db, id: string, actor: HoldActor, apply?: Apply) {
  const state = apply ? "released" : "purged";
  return afterExpiry(db, { id }, "decide hold", async (s) => {
    authorize(actor, "decide");
    const h = s.t.heldInput;
    const ts = nowIso();
    const [claim] = await s.q
      .update(h)
      .set({ state, decided_at: ts, decided_by: actor.by })
      .where(and(eq(h.id, id), eq(h.state, "held")))
      .returning({ id: h.id, target: h.target, kind: h.kind });
    if (!claim) {
      const [existing] = await s.q.select({ id: h.id }).from(h).where(eq(h.id, id));
      throw new AppError(existing ? "Input no longer held" : "Unknown hold");
    }
    if (apply) {
      const [row] = await s.q.select({ body: h.body }).from(h).where(eq(h.id, id));
      if (row?.body == null) throw new AppError("Missing held input");
      const finding = checkContent(row.body);
      if (finding.verdict === "refuse") throw new AppError(refusalMessage(finding.kind));
      await apply(row.body, claim.target, s);
    }
    await s.q.update(h).set({ body: null }).where(eq(h.id, id));
    await audit(s, ts, actor.by, state, claim);
  });
}

export function releaseHold(db: Db, id: string, actor: HoldActor, apply: Apply) {
  return decide(db, id, actor, apply);
}

export function purgeHold(db: Db, id: string, actor: HoldActor) {
  return decide(db, id, actor);
}
