import { and, desc, eq, sql } from "drizzle-orm";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { scopingEdit } from "./scoping-guard.ts";
import type { Store } from "./db/store.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";
import { packV2, type PackRecord } from "./pack-v2.ts";

type Binding = Extract<PackRecord["evidence"], { kind: "document" }>["condition"];
type Rule = { key: string; step: number; binding?: Binding };
const blank = { owner: "", evidence: "", passRule: "", validity: "" };
export type ConditionRow = Rule & typeof blank;
type Pack = Awaited<ReturnType<typeof packV2>>;

const fixed = [
  ["fixtures", "testers", "sr2-notice", "refuse-uploads"],
  ["acceptance", "fallback-rehearsal", "access", "no-open-harm"],
  ["acceptance", "no-harm-week", "reconciliation", "access"],
  ["valid-step-two", "reconciliation", "no-open-harm"],
].flatMap((names, step) => names.map(name => ({ key: step + "-" + name, step })));

function requirements(pack: Pack | null) {
  if (!pack) return null;
  const rules = new Map<string, Rule>(fixed.map(rule => [rule.key, rule]));
  const resolved = new Set([...pack.facts.claims, ...pack.facts.purposes]
    .filter(item => item.linksComplete).map(item => item.key));
  for (const { record, key: itemKey } of pack.items) {
    const e = record.evidence;
    if (e?.kind === "plan") continue;
    if (e?.kind !== "document" || !e.condition || !resolved.has(itemKey)) return null;
    const { key, step, document, version, check } = e.condition;
    const binding = { key, step, document, version, check };
    if (!pack.facts.conditions.some(c => c.key === key && c.step === step) ||
      !Bun.deepEquals(binding, e.condition, true) || document !== e.document || version !== e.version) return null;
    const previous = rules.get(key);
    if (previous && !Bun.deepEquals(previous.binding, binding)) return null;
    rules.set(key, { key, step, binding });
  }
  return [...rules.values()];
}

function validText(value: unknown) {
  return typeof value === "string" && value.length <= 300 && value.trim() === value && !/[<>\p{Cc}]/u.test(value);
}

function parseRows(value: unknown): ConditionRow[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  let filled = false;
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const { key, step, binding, owner, evidence, passRule, validity, ...extra } = row;
    if (Object.keys(extra).length || typeof key !== "string" || !key.trim() || seen.has(key) ||
      ![0, 1, 2, 3].includes(step) || ![owner, evidence, passRule, validity].every(validText)) return null;
    seen.add(key);
    if (owner || evidence || passRule || validity) filled = true;
    if ("binding" in row) {
      if (fixed.some(rule => rule.key === key) || !binding || binding.key !== key || binding.step !== step || typeof binding.document !== "string" ||
        !/^[1-9]\d*$/.test(binding.document) || !Number.isSafeInteger(binding.version) || binding.version < 1 ||
        binding.check !== "exists_before_real_access" || Object.keys(binding).length !== 5) return null;
    } else if (!fixed.some(rule => rule.key === key && rule.step === step)) return null;
  }
  return filled && fixed.every(rule => seen.has(rule.key)) ? value : null;
}

function decode(raw: string) {
  try {
    const record = JSON.parse(raw);
    return record && typeof record === "object" && Object.keys(record).length === 1 ? parseRows(record.rows) : null;
  } catch {
    return null;
  }
}

function align(rules: Rule[], rows: ConditionRow[] | null) {
  const byKey = new Map(rows?.map(row => [row.key, row]));
  let current = rows?.length === rules.length;
  const aligned = rules.map(rule => {
    const row = byKey.get(rule.key);
    if (row && row.step === rule.step && Bun.deepEquals(row.binding, rule.binding, true)) return row;
    current = false;
    return { ...rule, ...blank };
  });
  return { current, rows: aligned };
}

export async function readScopingConditions(store: Store, releaseId: string, pack: Pack | null) {
  const t = store.t.scopingRecord;
  const [latest] = await store.q.select({ revision: t.revision, record: t.record }).from(t)
    .where(and(eq(t.release_id, releaseId), eq(t.kind, "condition"), eq(t.key, "rollout")))
    .orderBy(desc(t.revision)).limit(1);
  const rules = requirements(pack);
  return { revision: latest?.revision ?? 0, available: !!rules,
    ...align(rules ?? [], latest && rules ? decode(latest.record) : null) };
}

export async function saveScopingConditions(store: Store, directory: StaffDirectory, personId: number, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 5)
    throw new Error("Invalid scoping input");
  const { initiative, release, workspace, expected, rows: submitted } = structuredClone(input) as Record<string, unknown>;
  if (typeof initiative !== "string" || !/^(PRJ|TEST)-\d+$/.test(initiative) ||
    typeof release !== "string" || !/^R\d+$/.test(release) ||
    (workspace !== "live" && workspace !== "test") ||
    typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0 || expected >= 2147483647 ||
    !Number.isSafeInteger(personId) || personId <= 0)
    throw new Error("Invalid scoping target");
  const rows = parseRows(submitted);
  if (!rows) throw new Error("Invalid rollout conditions");
  const releaseId = initiative + "/" + release;

  const validate = async (tx: Store) => {
    const { q, t } = tx;
    const { signinPerson: p, initiative: i, initiativeRelease: r } = t;
    if (tx.kind === "postgres") await q.select({
      staff: sql`pg_advisory_xact_lock(hashtext('staff'))`,
      planning: sql`pg_advisory_xact_lock(hashtext('planning'), hashtext(${initiative}))`,
    }).from(p).where(eq(p.id, personId));
    const [person] = await lockIntakeRows(tx, q.select().from(p).where(eq(p.id, personId)));
    const [row] = await lockIntakeRows(tx, q.select({ smoke: i.smoke_run_id, stage: r.stage, state: r.state })
      .from(i).innerJoin(r, eq(i.key, r.initiative_key)).where(and(eq(i.key, initiative), eq(r.id, releaseId))));
    if (!person || !row || row.smoke !== null || await smokeSubject(tx, personId) ||
      await releaseWorkspace(tx, initiative, release) !== workspace || row.stage !== 3 || row.state !== "active" ||
      !(await scopingEdit(tx, releaseId)).editable) throw new Error("Requires active unfrozen Scoping");
    const actor = await resolveActor(tx, directory, { personId }, { releaseId });
    if (!actor?.roles.includes("pm")) throw new Error("Assigned PM required");
    const pack = await packV2(tx, { initiative, release }).catch(() => null);
    const old = await readScopingConditions(tx, releaseId, pack);
    if (!old.available) throw new Error("Pack unavailable");
    const next = align(old.rows, rows);
    if (!next.current) throw new Error("Stale rollout conditions");
    if (old.revision !== expected) throw new Error("Stale scoping revision");
    if (old.current && Bun.deepEquals(old.rows, next.rows, true)) throw new Error("Duplicate scoping revision");
  };

  return jasperWrite(store, { directory }, { personId }, {
    name: "scoping.conditions", owner: "record_scoping_conditions", releaseId, target: releaseId + "/rollout",
    texts: rows.map(({ owner, evidence, passRule, validity }) => ({ owner, evidence, passRule, validity })),
    checkScreening: validate,
  }, async (tx, stamp) => {
    await validate(tx);
    const revision = expected + 1;
    await tx.q.insert(tx.t.scopingRecord).values({
      release_id: releaseId, kind: "condition", key: "rollout", revision, record: JSON.stringify({ rows }),
      recorded_by: stamp.by, recorded_at: new Date().toISOString(),
    });
    return { revision };
  });
}
