import type { Database } from "bun:sqlite";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { jasperWrite, type WriteCaller } from "./jasper-write.ts";
import { nowIso } from "./db.ts";
import { asStore, type Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { recordEventFor } from "./events.ts";
import { localToday, parseDate } from "./overnight.ts";

type Db = Database | Store;
type Capability = Store["t"]["capability"]["$inferSelect"];
type Need = Store["t"]["capabilityNeed"]["$inferSelect"];
export interface CapabilityInput {
  by: string;
  on?: string | undefined;
  name?: string | undefined;
  provider_kind?: string | undefined;
  provider?: string | undefined;
  state?: string | undefined;
  initiative?: string | undefined;
  release?: string | undefined;
  stage?: string | undefined;
}

function required(field: string, value?: string) {
  if (!value?.trim()) throw new UsageError(`${field} is required`);
  return value.trim();
}

export function checkKey(key: string) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(key) || ["checks", "matches"].includes(key))
    throw new UsageError(`Invalid or reserved capability key '${key}'`);
}

function initiative(value?: string) {
  if (!value || !/^[A-Z][A-Z0-9]*-[0-9]+$/.test(value)) throw new UsageError("Invalid initiative");
  return value;
}

function consumer(input: CapabilityInput) {
  const release = input.release;
  if (!release || !/^R[0-9]+$/.test(release)) throw new UsageError("Invalid release");
  return { initiative: initiative(input.initiative), release };
}

function fields(input: CapabilityInput, old?: Capability) {
  const name = required("name", input.name ?? old?.name);
  const state = input.state ?? old?.state ?? "proposed";
  if (!["proposed", "planned", "live"].includes(state)) throw new UsageError("Invalid state");
  const provider_kind = input.provider_kind ?? old?.provider_kind ?? "none";
  if (!["none", "release", "provider_project", "vendor"].includes(provider_kind))
    throw new UsageError("Invalid provider-kind");
  if (provider_kind === "none") {
    if (input.provider !== undefined) throw new UsageError("--provider needs a provider-kind other than none");
    return { name, state, provider_kind, provider: null };
  }
  const provider = required(
    "provider",
    input.provider ?? (input.provider_kind === undefined ? (old?.provider ?? undefined) : undefined),
  );
  if (provider_kind === "release" && !/^[A-Z][A-Z0-9]*-[0-9]+\/R[0-9]+$/.test(provider))
    throw new UsageError("Invalid release provider");
  if (provider_kind === "provider_project" && !/^[A-Z][A-Z0-9]*-[0-9]+$/.test(provider))
    throw new UsageError("Invalid provider initiative");
  return { name, state, provider_kind, provider };
}

function write<T>(
  db: Db,
  key: string,
  input: CapabilityInput,
  type: string,
  change: (s: Store, by: string, on: string, ts: string) => Promise<T>,
) {
  checkKey(key);
  const by = required("by", input.by);
  const on = parseDate(input.on ?? localToday(), "--on day");
  return asStore(db).txn(type, async (s) => {
    const ts = nowIso();
    const row = await change(s, by, on, ts);
    await recordEventFor(s, { ts, source: "capability", type, actor: by, payload: row });
    return row;
  });
}

async function lookup(s: Store, key: string) {
  checkKey(key);
  const [row] = await s.q.select().from(s.t.capability).where(eq(s.t.capability.key, key));
  if (!row) throw new UsageError(`Unknown capability key '${key}'`);
  return row;
}

export async function addCapability(db: Db, key: string, input: CapabilityInput) {
  return write(db, key, input, "capability_added", async (s, by, on, ts) => {
    const [row] = await s.q
      .insert(s.t.capability)
      .values({ key, ...fields(input), recorded_by: by, recorded_on: on, created_at: ts, updated_at: ts })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new UsageError(`Duplicate capability key '${key}'`);
    return row;
  });
}

export async function setCapability(db: Db, key: string, input: CapabilityInput) {
  return write(db, key, input, "capability_set", async (s, by, on, ts) => {
    const c = s.t.capability;
    const old = await lookup(s, key);
    const next = fields(input, old);
    const [row] = await s.q
      .update(c)
      .set({
        name: input.name === undefined ? undefined : next.name,
        state: input.state,
        provider_kind: input.provider_kind,
        provider: input.provider_kind !== undefined || input.provider !== undefined ? next.provider : undefined,
        updated_by: by,
        updated_on: on,
        updated_at: ts,
      })
      .where(and(eq(c.key, key), eq(c.provider_kind, old.provider_kind)))
      .returning();
    if (!row) throw new UsageError("Provider kind changed, retry set");
    return row;
  });
}

export async function recordNeed(db: Db, key: string, input: CapabilityInput) {
  return write(db, key, input, "need_recorded", async (s, by, on) => {
    await lookup(s, key);
    const [row] = await s.q
      .insert(s.t.capabilityNeed)
      .values({ capability: key, ...consumer(input), recorded_by: by, recorded_on: on })
      .onConflictDoNothing()
      .returning();
    if (!row) throw new UsageError("Duplicate need for capability, initiative and release");
    return row;
  });
}

export async function confirmNeed(db: Db, key: string, input: CapabilityInput) {
  return write(db, key, input, "need_confirmed", async (s, by, on) => {
    await lookup(s, key);
    if (input.stage !== "scoping")
      throw new UsageError(
        "Expected --stage scoping. Spec 5.14: A capability need counts only when the PM records a confirmation during Scoping.",
      );
    const { initiative, release } = consumer(input);
    const n = s.t.capabilityNeed;
    const match = and(eq(n.capability, key), eq(n.initiative, initiative), eq(n.release, release));
    const [row] = await s.q
      .update(n)
      .set({ confirmed_by: by, confirmed_on: on, confirmed_stage: input.stage })
      .where(and(match, isNull(n.confirmed_on)))
      .returning();
    if (!row) {
      const [existing] = await s.q.select().from(n).where(match);
      throw new UsageError(existing ? "Need already confirmed" : "Record the need first");
    }
    return row;
  });
}

const eligible = ["none", "release"];
function refusal(c: Capability, confirmed: Need[]) {
  if (c.proposal_initiative) return "Provider proposal already recorded";
  if (!eligible.includes(c.provider_kind)) return `Cannot propose for provider kind ${c.provider_kind}`;
  if (new Set(confirmed.map((n) => n.initiative)).size < 2) return "Two distinct initiatives must confirm the need";
}

function detail(c: Capability, needs: Need[]) {
  const confirmed_needs = needs.filter((n) => n.confirmed_stage === "scoping" && n.confirmed_on);
  return { ...c, confirmed_needs, provider_proposal_due: !refusal(c, confirmed_needs) };
}

export async function listCapabilities(db: Db) {
  const { q, t } = asStore(db);
  const rows = await q.select().from(t.capability).orderBy(t.capability.name, t.capability.key);
  const grouped = new Map<string, Need[]>();
  const n = t.capabilityNeed;
  for (const need of await q.select().from(n).where(eq(n.confirmed_stage, "scoping")).orderBy(n.confirmed_on, n.id)) {
    const group = grouped.get(need.capability) ?? [];
    group.push(need);
    grouped.set(need.capability, group);
  }
  return rows.map((c) => detail(c, grouped.get(c.key) ?? []));
}

export async function showCapability(db: Db, key: string) {
  const s = asStore(db);
  const c = await lookup(s, key);
  const n = s.t.capabilityNeed;
  const needs = await s.q.select().from(n).where(eq(n.capability, key)).orderBy(n.id);
  return { ...detail(c, needs), needs };
}

export async function proposeProvider(db: Db, key: string, input: CapabilityInput) {
  return write(db, key, input, "provider_proposed", async (s, by, on, ts) => {
    const proposal_initiative = initiative(input.initiative);
    const current = await showCapability(s, key);
    const reason = refusal(current, current.confirmed_needs);
    if (reason) throw new UsageError(reason);
    const c = s.t.capability;
    const [row] = await s.q
      .update(c)
      .set({ proposal_initiative, proposal_by: by, proposal_on: on, updated_at: ts })
      .where(and(eq(c.key, key), isNull(c.proposal_initiative), inArray(c.provider_kind, eligible)))
      .returning();
    if (!row) throw new UsageError("Provider or proposal changed");
    return row;
  });
}

export const capabilityWrites = {
  add: addCapability,
  set: setCapability,
  needs: recordNeed,
  confirm: confirmNeed,
  propose: proposeProvider,
};

export function writeCapability(db: Db, caller: WriteCaller, action: keyof typeof capabilityWrites, key: string, input: CapabilityInput) {
  return jasperWrite<unknown>(db, {}, caller, {
    name: `capability.${action}`, target: `capability:${action}`, texts: { ...input, key },
  }, s => capabilityWrites[action](s, key, input));
}
