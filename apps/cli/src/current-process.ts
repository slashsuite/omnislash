import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { baselineChecks } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "./db/store.ts";
import { nowIso } from "./db.ts";
import { UsageError } from "./errors.ts";
import { hasOpenHold } from "./held-input.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite } from "./jasper-write.ts";
import { jasperFacts } from "./release-facts.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { ownsWrite, resolveActor, type StaffDirectory } from "./staff.ts";

export type Evidence = {
  /** A phase starts at this step and runs until the next named step. */
  steps: { path: string; step: string; lane: string; phase?: string }[];
  exceptions: { exception: string }[];
  noExceptions: boolean;
  handoffs: { today: string; destination: string }[];
  noHandoffs: boolean;
  fields: { name: string; location: string; source: string; sensitive: boolean; handling: string; role?: string; flowStep?: string }[];
};
const owners = { save: "edit_process", process: "validate_process", data: "validate_map" } as const;
type Input = {
  initiative: string;
  release: string;
  workspace: "live" | "test";
  revision: number;
} & ({ action: "save"; evidence: Evidence } | { action: "process" | "data" });

function valid(ok: unknown): asserts ok {
  if (!ok) throw new UsageError("Use only field names and places. Check all entries and sensitive markings.");
}
function shape(row: object, keys: string[]) {
  valid(
    row &&
      typeof row === "object" &&
      !Array.isArray(row) &&
      Object.keys(row).length === keys.length &&
      keys.every((k) => Object.hasOwn(row, k)),
  );
}
function clean(input: Evidence): Evidence {
  shape(input, ["steps", "exceptions", "noExceptions", "handoffs", "noHandoffs", "fields"]);
  function rows<T extends object>(list: T[], keys: (keyof T & string)[]): T[] {
    valid(Array.isArray(list) && list.length <= 200);
    return Array.from(list, (row) => {
      shape(row, keys);
      return Object.fromEntries(
        keys.map((key) => {
          const value = row[key];
          if (key === "sensitive") {
            valid(typeof value === "boolean");
            return [key, value];
          }
          valid(typeof value === "string" && value.length <= 300 && !/[\r\n]/.test(value));
          return [key, value.trim()];
        }),
      ) as T;
    });
  }
  const { noExceptions, noHandoffs } = input;
  valid(typeof noExceptions === "boolean" && typeof noHandoffs === "boolean");
  valid(Array.isArray(input.steps));
  // Omit blank names so revisions without phases compare exactly as before.
  const steps = rows(
    input.steps.map((row) => ({ phase: "", ...row })),
    ["path", "step", "lane", "phase"],
  ).map(({ phase, ...row }) => (phase ? { ...row, phase } : row));
  const exceptions = rows(input.exceptions, ["exception"]);
  const handoffs = rows(input.handoffs, ["today", "destination"]);
  valid(Array.isArray(input.fields));
  const fields = rows(
    input.fields.map(row => ({ role: "", flowStep: "", ...row })),
    ["name", "location", "source", "sensitive", "handling", "role", "flowStep"],
  ).map(({ role, flowStep, ...row }) => ({ ...row, ...(role && { role }), ...(flowStep && { flowStep }) }));
  valid(!(noExceptions && exceptions.length) && !(noHandoffs && handoffs.length));
  return { steps, exceptions, noExceptions, handoffs, noHandoffs, fields };
}
// Step order carries meaning. Map rows identify fields independently of display order.
function comparable({ fields, ...walk }: Evidence, sharedOnly = false) {
  const rows = fields.map(field => JSON.stringify(sharedOnly ? [field.name, field.source] : field));
  return JSON.stringify({ ...walk, fields: rows.sort() });
}

export async function processRecord(s: Store, id: string) {
  const { q, t } = s;
  const hold = await processHold(s, id);
  const r = t.processRevision,
    v = t.processValidation;
  const [latest] = await q.select().from(r).where(eq(r.release_id, id)).orderBy(desc(r.revision)).limit(1);
  const evidence = latest ? clean(JSON.parse(latest.evidence)) : null;
  const corrections: string[] = [];
  const filled = (rows: object[]) => rows.length > 0 && rows.every((row) => !Object.values(row).includes(""));
  if (!evidence || !filled(evidence.steps)) corrections.push("Complete the ordered steps, paths and lanes.");
  if (!evidence || !(evidence.noExceptions || filled(evidence.exceptions)))
    corrections.push("List exceptions or confirm none.");
  if (!evidence || !(evidence.noHandoffs || filled(evidence.handoffs)))
    corrections.push("List handoffs and destinations or confirm none.");
  const namesAndPlacesOnly = !hold && !!evidence && filled(evidence.fields);
  if (!evidence || !filled(evidence.fields)) corrections.push("Complete the data map.");
  const revision = latest?.revision ?? 0;
  const signatures = latest
    ? await q
        .select()
        .from(v)
        .where(and(eq(v.release_id, id), gte(v.revision, latest.shared_revision)))
    : [];
  const process = signatures.find((s) => s.owner === "process" && s.revision <= revision) ?? null;
  const data = signatures.find((s) => s.owner === "data" && s.revision === revision) ?? null;
  const ids = [process, data].flatMap((signature) => (signature ? [Number(signature.signed_by.slice(7))] : []));
  const people = ids.length
    ? await q
        .select({ id: t.signinPerson.id, name: t.signinPerson.name })
        .from(t.signinPerson)
        .where(inArray(t.signinPerson.id, ids))
    : [];
  function signed(signature: typeof process) {
    if (!signature) return null;
    const person = people.find((p) => "person:" + p.id === signature.signed_by);
    return { ...signature, signer: person?.name || signature.signed_by };
  }
  const facts = { processValidated: !!process, mapValidated: !!data, namesAndPlacesOnly };
  const checks = baselineChecks({
    ...jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] }),
    ...facts,
  });
  return {
    revision,
    sharedRevision: latest?.shared_revision ?? 0,
    evidence,
    corrections,
    hold,
    process: signed(process),
    data: signed(data),
    facts,
    checks,
  };
}

async function processHold(s: Store, id: string) {
  return (await hasOpenHold(s, "process:" + id)) || (await hasOpenHold(s, "intake:" + id));
}

export async function writeProcess(
  s: Store,
  directory: StaffDirectory,
  { personId }: { personId: number },
  input: Input,
) {
  valid(input && typeof input === "object");
  const { initiative, release, workspace, revision, action } = input;
  valid(
    typeof action === "string" &&
      Object.hasOwn(owners, action) &&
      Number.isSafeInteger(revision) &&
      revision >= 0 &&
      typeof initiative === "string" &&
      typeof release === "string" &&
      (workspace === "test" || workspace === "live"),
  );
  shape(input, [
    "initiative",
    "release",
    "workspace",
    "revision",
    "action",
    ...(action === "save" ? ["evidence"] : []),
  ]);
  const evidence = input.action === "save" ? clean(input.evidence) : null;
  const releaseId = initiative + "/" + release,
    caller = { personId },
    owner = owners[action];
  async function current(tx: Store) {
    const person = await lockProcess(tx, input, personId);
    const actor = await resolveActor(tx, directory, caller, { releaseId });
    if (!actor || !ownsWrite(actor, owner) || actor.email !== person.email.toLowerCase())
      throw new UsageError("Current assignment required");
    const record = await processRecord(tx, releaseId);
    if (record.hold) throw new UsageError("Resolve the open hold first.");
    if (record.revision !== revision) throw new UsageError("Stale revision. Reload the page.");
    return record;
  }
  await jasperWrite(
    s,
    { directory },
    caller,
    {
      name: "process." + action,
      owner,
      releaseId,
      target: "process:" + releaseId,
      texts: evidence ?? {},
      checkScreening: async (tx) => {
        await current(tx);
      },
    },
    async (tx, stamp) => {
      const record = await current(tx);
      if (action !== "save") {
        if (record.corrections.length) throw new UsageError("Evidence incomplete");
        if (record[action]) throw new UsageError("Already validated");
        await tx.q
          .insert(tx.t.processValidation)
          .values({ release_id: releaseId, revision, owner: action, signed_by: stamp.by, signed_at: nowIso() });
        return;
      }
      if (!evidence || (record.evidence && comparable(record.evidence) === comparable(evidence))) return;
      const unchanged = record.evidence && comparable(record.evidence, true) === comparable(evidence, true);
      await tx.q.insert(tx.t.processRevision).values({
        release_id: releaseId,
        revision: revision + 1,
        shared_revision: unchanged ? record.sharedRevision : revision + 1,
        evidence: JSON.stringify(evidence),
        recorded_by: stamp.by,
        recorded_at: nowIso(),
      });
    },
  );
}

export async function lockProcess(
  tx: Store,
  { initiative, release, workspace }: Pick<Input, "initiative" | "release" | "workspace">,
  personId: number,
) {
  const releaseId = initiative + "/" + release;
  const { q, t } = tx;
  const i = t.initiative,
    r = t.initiativeRelease;
  const [person] = await lockIntakeRows(tx, q.select().from(t.signinPerson).where(eq(t.signinPerson.id, personId)));
  const [row] = await lockIntakeRows(
    tx,
    q
      .select({ i, r })
      .from(i)
      .innerJoin(r, eq(i.key, r.initiative_key))
      .where(and(eq(i.key, initiative), eq(r.id, releaseId))),
  );
  if (!row || row.i.smoke_run_id !== null || (await releaseWorkspace(tx, initiative, release)) !== workspace)
    throw new UsageError("Invalid release");
  if (row.r.stage !== 2 || row.r.state !== "active") throw new UsageError("Active stage 2 required");
  if (!person || (await smokeSubject(tx, personId))) throw new UsageError("Invalid session");
  if (tx.kind === "postgres") {
    await lockIntakeRows(tx, q.select().from(t.projectRole).where(eq(t.projectRole.initiative_key, initiative)));
    await lockIntakeRows(tx, q.select().from(t.staffRole).where(eq(t.staffRole.email, person.email)));
    await lockIntakeRows(tx, q.select().from(t.staffGrant).where(eq(t.staffGrant.grantee, person.email)));
  }
  return person;
}
