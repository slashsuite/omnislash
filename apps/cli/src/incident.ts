import { createLink } from "./jasper-link.ts";
import { and, count, eq, isNull, lt } from "drizzle-orm";
import type { Store } from "./db/store.ts";
import { recordEventFor } from "./events.ts";
import { normalizeEmail, queueNotification } from "./needs-you.ts";

type Routing = { io: string | null; deputyIo: string | null };
type ReadRouting = { io: string | string[] | null; deputyIo: string | string[] | null };
type Incident = Store["t"]["incident"]["$inferSelect"];
type DetailVerdict = { verdict: "pass" } | { verdict: "refuse" } | { verdict: "hold"; holdId: string };
type Input = { raisedBy: string; source: Incident["source"]; alertKey?: string; details?: string };
type Dependencies = { routing: Routing; checkDetails(text: string): Promise<DetailVerdict>; now?: () => string };

function reference() {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  return "INC-" + Array.from(crypto.getRandomValues(new Uint8Array(10)), byte => alphabet[byte & 31]).join("");
}

export async function raiseIncident(store: Store, input: Input, deps: Dependencies) {
  const now = deps.now ?? (() => new Date().toISOString());
  const receivedAt = now();
  const { details, source } = input;
  const actor = source === "staff" ? normalizeEmail(input.raisedBy) : input.raisedBy;
  const ref = await store.txn("raise incident", async tx => {
    const t = tx.t.incident;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ref = reference();
      const inserted = await tx.q.insert(t).values({
        ref, received_at: receivedAt, source, raised_by: actor,
        alert_key: source === "staff" ? null : input.alertKey ?? null,
        detail_state: details ? "pending" : "none",
      }).onConflictDoNothing({ target: t.ref }).returning({ ref: t.ref });
      if (!inserted.length) continue;
      const { io, deputyIo } = deps.routing;
      if (io?.trim()) {
        for (const email of new Set([normalizeEmail(io), normalizeEmail(deputyIo ?? "")])) {
          if (email) await queueNotification(tx, email, "incident", "incident_raised", ref, receivedAt);
        }
      }
      await recordEventFor(tx, { ts: receivedAt, source: "jasper", type: "incident.raised", actor, payload: { ref } });
      return ref;
    }
    throw new Error("Could not allocate incident reference");
  });

  const detailState = details ? await saveDetails(store, ref, details, deps.checkDetails, now) : "none";
  return { ref, receivedAt, detailState };
}

async function saveDetails(store: Store, ref: string, body: string, check: Dependencies["checkDetails"], now: () => string): Promise<Incident["detail_state"]> {
  try {
    const result = await check(body);
    return await store.txn("save incident details", async tx => {
      const t = tx.t.incident;
      const state = result.verdict === "pass" ? "saved" : result.verdict === "hold" ? "held" : "refused";
      if (state === "saved") await tx.q.insert(tx.t.incidentDetail).values({ ref, body, saved_at: now() });
      await tx.q.update(t).set({ detail_state: state, detail_hold_id: result.verdict === "hold" ? result.holdId : null }).where(eq(t.ref, ref));
      return state;
    });
  } catch {
    const t = store.t.incident;
    try {
      await store.q.update(t).set({ detail_state: "check_failed" }).where(eq(t.ref, ref));
      return "check_failed";
    } catch {
      return "pending";
    }
  }
}

export async function readIncident(store: Store, ref: string, viewerEmail: string, routing: ReadRouting) {
  const email = normalizeEmail(viewerEmail);
  if (!email || ![routing.io, routing.deputyIo].flat().some(person => person && normalizeEmail(person) === email)) return null;
  const { incident: i, incidentDetail: d } = store.t;
  const [row] = await store.q.select({ ref: i.ref, received_at: i.received_at, source: i.source, detail_state: i.detail_state, body: d.body })
    .from(i).leftJoin(d, and(eq(i.ref, d.ref), eq(i.detail_state, "saved"))).where(eq(i.ref, ref));
  return row ?? null;
}

function renderIncidentMail(incident: Pick<Incident, "ref" | "received_at" | "source">, linkBase: string, linkId: string) {
  const { ref, received_at, source } = incident;
  const origin = source === "staff" ? "raised by staff" : "raised from an operator alert";
  return {
    subject: `Incident ${ref} needs you`,
    text: `${ref} received ${received_at}, ${origin}\n${linkBase.replace(/\/$/, "")}/projects/l/${linkId}`,
  };
}

export async function renderIncidentMailFor(store: Store, ref: string, linkBase: string, mailId: number) {
  const i = store.t.incident;
  const [receipt] = await store.q.select({ ref: i.ref, received_at: i.received_at, source: i.source }).from(i).where(eq(i.ref, ref));
  if (!receipt) throw new TypeError("Incident receipt missing");
  return renderIncidentMail(receipt, linkBase, await createLink(store, "incident", ref, mailId));
}

export async function unroutedIncidents(store: Store, now: string, minutes: number) {
  const { incident: i, mailOutbox: m } = store.t;
  const cutoff = new Date(Date.parse(now) - minutes * 60_000).toISOString();
  // The left join retains a single null row for a receipt with no recipients.
  return await store.q.select({ ref: i.ref, unsent: count(m.id) }).from(i)
    .leftJoin(m, and(eq(m.ref, i.ref), eq(m.kind, "incident_raised")))
    .where(and(lt(i.received_at, cutoff), isNull(m.sent_at))).groupBy(i.ref).orderBy(i.ref);
}
