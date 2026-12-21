import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { measureDefinitionGaps, type MeasureDefinition } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "./db/store.ts";
import { nowIso } from "./db.ts";
import { UsageError } from "./errors.ts";
import { hasOpenHold } from "./held-input.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { resolveActor, type StaffDirectory } from "./staff.ts";

type Measure = MeasureDefinition["measures"][number];
type Definition = {
  register: string;
  countRule: string;
  sample: string;
  savingsFormula: string;
  exclusions: string[];
  qualityLimits: string[];
  measures: { key: string; unit: string }[];
};
export type MeasureChange =
  | { action: "define"; definition: Definition }
  | { action: "limits"; limits: Omit<Measure, "unit">[] }
  | { action: "sign_pm" | "sign_owner" };
export type MeasureInput = MeasureChange & {
  initiative: string;
  release: string;
  revision: number;
  workspace: "live" | "test";
};
const decisions = {
  define: "define_measure",
  limits: "set_measure_limits",
  sign_pm: "sign_measure_pm",
  sign_owner: "sign_measure_owner",
} as const;
function valid(ok: unknown): asserts ok {
  if (!ok) throw new UsageError("Check measure fields, unique keys and numeric limits.");
}
function shape(value: object, fields: string, optional = false) {
  const keys = fields.split(" ");
  valid(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)) &&
      (optional || keys.every((k) => Object.hasOwn(value, k))),
  );
}
function clean(value: string) {
  valid(typeof value === "string" && value.length <= 2000);
  return value.trim();
}
function list<T>(values: T[]) {
  valid(Array.isArray(values) && values.length <= 100);
  return Array.from(values);
}
function parse(input: MeasureInput): MeasureChange {
  valid(input && typeof input.action === "string" && Object.hasOwn(decisions, input.action));
  const { action, revision, workspace, initiative, release } = input;
  shape(
    input,
    "initiative release revision workspace action" +
      (action === "define" ? " definition" : action === "limits" ? " limits" : ""),
  );
  valid(
    Number.isSafeInteger(revision) &&
      revision >= 0 &&
      (workspace === "live" || workspace === "test") &&
      clean(initiative) &&
      clean(release),
  );
  const seen = new Set<string>();
  function key(k: string) {
    valid(typeof k === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(k) && !seen.has(k.toLowerCase()));
    seen.add(k.toLowerCase());
    return k;
  }
  if (input.action === "define") {
    const d = input.definition;
    shape(d, "register countRule sample savingsFormula exclusions qualityLimits measures");
    const lines = (a: string[]) => list(a).map(clean).filter(Boolean);
    return {
      action: "define",
      definition: {
        register: clean(d.register),
        countRule: clean(d.countRule),
        sample: clean(d.sample),
        savingsFormula: clean(d.savingsFormula),
        exclusions: lines(d.exclusions),
        qualityLimits: lines(d.qualityLimits),
        measures: list(d.measures).map((m) => {
          shape(m, "key unit");
          return { key: key(m.key), unit: clean(m.unit) };
        }),
      },
    };
  }
  if (input.action === "limits")
    return {
      action: "limits",
      limits: list(input.limits).map((m) => {
        shape(m, "key day30 day90", true);
        const result: Omit<Measure, "unit"> = { key: key(m.key) };
        for (const day of ["day30", "day90"] as const) {
          const limits = m[day];
          if (limits === undefined) continue;
          shape(limits, "success failure", true);
          for (const outcome of ["success", "failure"] as const) {
            const l = limits[outcome];
            if (l === undefined) continue;
            shape(l, "op value");
            valid(["<", "<=", ">", ">="].includes(l.op) && Number.isFinite(l.value));
            (result[day] ??= {})[outcome] = { op: l.op, value: l.value };
          }
        }
        return result;
      }),
    };
  return { action: input.action };
}

async function assignment(
  s: Store,
  directory: StaffDirectory,
  id: string,
  personId: number,
  role: "pm" | "business_owner",
) {
  const actor = await resolveActor(s, directory, { personId }, { releaseId: id });
  if (!actor?.roles.includes(role)) return null;
  const { projectRole: p, staffRole: r, initiativeRelease: i } = s.t;
  const [row] = await s.q
    .select({ id: p.id })
    .from(p)
    .innerJoin(i, eq(i.initiative_key, p.initiative_key))
    .where(and(eq(i.id, id), eq(p.role, role), eq(p.email, actor.email), isNull(p.ended_at)));
  if (!row) return null;
  if (role === "business_owner") return { assignment_id: row.id, staff_id: null };
  const [company] = await s.q
    .select()
    .from(r)
    .where(and(eq(r.email, actor.email), eq(r.role, "pm"), isNull(r.ended_at)));
  return company ? { assignment_id: row.id, staff_id: company.id } : null;
}
// A refusal reopens only the package it names, never a subsequent freeze.
async function frozenPackage(s: Store, id: string) {
  const { packageSnapshot: f, initiativeRelease: r, event: e } = s.t;
  const [latest] = await s.q
    .select({ snapshot: f.id, at: f.frozen_at, stage: r.stage, state: r.state, entered: r.stage_entered_at })
    .from(f)
    .innerJoin(r, eq(f.release_id, r.id))
    .where(eq(f.release_id, id))
    .orderBy(desc(f.n))
    .limit(1);
  if (!latest) return false;
  if (latest.stage !== 3 || latest.state !== "active") return true;
  const refusals = await s.q
    .select({ payload: e.payload, actor: e.actor })
    .from(e)
    .where(and(eq(e.source, "jasper"), eq(e.type, "release.refused"), gte(e.ts, latest.at), gte(e.ts, latest.entered)));
  return !refusals.some(({ payload, actor }) => {
    if (!payload || !actor || !/^person:[1-9]\d*$/.test(actor)) return false;
    try {
      const decision = JSON.parse(payload);
      return (
        decision?.release === id &&
        decision.snapshot === latest.snapshot &&
        typeof decision.reason === "string" &&
        !!decision.reason.trim()
      );
    } catch {
      return false;
    }
  });
}
export async function measureRecord(s: Store, id: string, directory: StaffDirectory) {
  const { measureRevision: r, measureSignature: v, signinPerson: p, projectRole: a } = s.t;
  const frozen = await frozenPackage(s, id);
  // Frozen packages have their own evidence. Never substitute a live definition.
  const [row] = frozen ? [] : await s.q.select().from(r).where(eq(r.release_id, id)).orderBy(desc(r.revision)).limit(1);
  const revision = row?.revision ?? 0;
  const signatures = row
    ? await s.q
        .select({ signature: v, name: p.name, role: a.role })
        .from(v)
        .innerJoin(p, eq(p.id, v.person_id))
        .innerJoin(a, eq(a.id, v.assignment_id))
        .where(and(eq(v.release_id, id), eq(v.revision, revision), isNull(a.ended_at)))
    : [];
  async function signed(role: "pm" | "business_owner") {
    for (const { signature: x, name, role: held } of signatures) {
      if (held !== role) continue;
      const current = await assignment(s, directory, id, x.person_id, role);
      if (current?.assignment_id === x.assignment_id && current.staff_id === x.staff_id)
        return { name: name || "Person " + x.person_id, at: x.signed_at };
    }
    return null;
  }
  const pm = await signed("pm"),
    owner = await signed("business_owner");
  const content: Omit<MeasureDefinition, "pmSigned" | "ownerSigned"> | null = row ? JSON.parse(row.definition) : null;
  const definition = content ? { ...content, pmSigned: !!pm, ownerSigned: !!owner } : null;
  const hold = (await hasOpenHold(s, "measure:" + id)) || (await hasOpenHold(s, "intake:" + id));
  return {
    revision,
    definition,
    pm,
    owner,
    hold,
    frozen,
    gaps: measureDefinitionGaps(definition ?? undefined),
    complete: !!definition && !measureDefinitionGaps({ ...definition, pmSigned: true, ownerSigned: true }).length,
  };
}
export async function measureAccess(s: Store, directory: StaffDirectory, id: string, personId: number) {
  if (await smokeSubject(s, personId)) return { pm: false, owner: false };
  return {
    pm: !!(await assignment(s, directory, id, personId, "pm")),
    owner: !!(await assignment(s, directory, id, personId, "business_owner")),
  };
}
export async function writeMeasure(
  s: Store,
  directory: StaffDirectory,
  { personId }: { personId: number },
  input: MeasureInput,
) {
  const change = parse(input);
  const { initiative, release, workspace, revision } = input;
  const id = initiative + "/" + release;
  const { action } = change;
  const role = action === "define" || action === "sign_pm" ? "pm" : "business_owner";
  async function current(tx: Store) {
    const { q, t } = tx;
    const { initiative: i, initiativeRelease: r, signinPerson: p } = t;
    if (tx.kind === "postgres")
      await q
        .select({ staff: sql`pg_advisory_xact_lock(hashtext('staff'))` })
        .from(p)
        .where(eq(p.id, personId));
    const [row] = await lockIntakeRows(
      tx,
      q
        .select({ i, r })
        .from(i)
        .innerJoin(r, eq(i.key, r.initiative_key))
        .where(and(eq(i.key, initiative), eq(r.id, id))),
    );
    await lockIntakeRows(tx, q.select().from(p).where(eq(p.id, personId)));
    if (
      !row ||
      row.i.smoke_run_id !== null ||
      row.r.stage !== 3 ||
      row.r.state !== "active" ||
      (await releaseWorkspace(tx, initiative, release)) !== workspace ||
      (await smokeSubject(tx, personId))
    )
      throw new UsageError("Active Scoping release required.");
    const grant = await assignment(tx, directory, id, personId, role);
    if (!grant) throw new UsageError("Current assignment required.");
    // The release lock serializes this snapshot check with freezeSnapshot and moveRelease.
    const record = await measureRecord(tx, id, directory);
    if (record.frozen) throw new UsageError("Release frozen.");
    if (record.hold) throw new UsageError("Release on hold.");
    if (record.revision !== revision) throw new UsageError("Stale version. Reload the page.");
    const previous = record.definition;
    let content: Omit<MeasureDefinition, "pmSigned" | "ownerSigned"> | null = null;
    if (change.action === "define") {
      content = {
        ...change.definition,
        measures: change.definition.measures.map(
          (m) => previous?.measures.find((old) => old.key === m.key && old.unit === m.unit) ?? m,
        ),
      };
    } else if (change.action === "limits") {
      valid(previous && previous.measures.length && change.limits.length === previous.measures.length);
      content = {
        ...previous,
        measures: previous.measures.map((m) => {
          const limits = change.limits.find((l) => l.key === m.key);
          valid(limits);
          return {
            key: m.key,
            unit: m.unit ?? "",
            ...(limits.day30 && { day30: limits.day30 }),
            ...(limits.day90 && { day90: limits.day90 }),
          };
        }),
      };
    } else if (!record.complete || (role === "pm" ? record.pm : record.owner))
      throw new UsageError("Incomplete or already signed.");
    const serialize = (d: Omit<MeasureDefinition, "pmSigned" | "ownerSigned">) =>
      JSON.stringify(d, (k, v) => (k === "pmSigned" || k === "ownerSigned" ? undefined : v));
    return { grant, definition: content ? serialize(content) : null, prior: previous ? serialize(previous) : null };
  }
  await jasperWrite(
    s,
    { directory },
    { personId },
    {
      name: "measure." + action,
      decision: decisions[action],
      releaseId: id,
      target: "measure:" + id + ":" + revision,
      texts: change,
      checkScreening: async (tx) => {
        await current(tx);
      },
    },
    async (tx) => {
      const { grant, definition, prior } = await current(tx);
      if (!definition)
        await tx.q
          .insert(tx.t.measureSignature)
          .values({ release_id: id, revision, ...grant, person_id: personId, signed_at: nowIso() });
      else if (definition !== prior)
        await tx.q
          .insert(tx.t.measureRevision)
          .values({ release_id: id, revision: revision + 1, definition, recorded_by: personId, recorded_at: nowIso() });
    },
  );
}
