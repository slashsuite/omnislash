import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { measureAccess, type MeasureChange } from "./measure-definition.ts";
import { fields, personTarget } from "./person-intake.ts";
import { loadScoping } from "./scoping-facts.ts";
import { writeConditions, type ConditionsChange } from "./scoping-save-conditions.ts";
import { writePrivacy, type PrivacyChange } from "./scoping-save-privacy.ts";
import { writeCost } from "./scoping-save-cost.ts";
import { saveMeasure } from "./scoping-save-measure.ts";
import { writeOverlap } from "./scoping-save-overlap.ts";
import { scopingAccess, type ScopingInput } from "./scoping-plan.ts";
import { editableRecords, scopingWrite } from "./scoping-save-planning.ts";
import { writePack } from "./scoping-save-pack.ts";
import { writeStaffRule } from "./scoping-save-staff-rules.ts";
import type { PackInput } from "./scoping-pack.ts";
import type { StaffRuleInput } from "./scoping-staff-rules.ts";
import { writePlan } from "./scoping-save-plans.ts";
import { staffDirectoryFor } from "./staff-admin.ts";
import { resolveActor } from "./staff.ts";

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function decode(token: unknown): unknown {
  if (typeof token === "string") {
    try {
      const value: unknown = JSON.parse(Buffer.from(token, "base64url").toString());
      if (encode(value) === token) return value;
    } catch { /* malformed token */ }
  }
  throw new UsageError("Use the version from ob project scoping");
}

export async function personScoping(s: Store, person: { personId: number }, body: Record<string, unknown>) {
  fields(body, ["ref", "action"]);
  const directory = staffDirectoryFor(s);
  const staff = await resolveActor(s, directory, person);
  const smoke = await smokeSubject(s, person.personId);
  const session = { person: { ...person, staff }, smoke };
  const a = body.action;
  const type = (a as { type?: unknown } | null)?.type;
  if (type === "scoping" && (!staff || smoke)) throw new UsageError("Active staff required");
  const target = await personTarget(s, body.ref);
  const { initiative, release } = target;
  if (type === "scoping") {
    fields(a, ["type"]);
    const view = await loadScoping(s, initiative, release, person.personId);
    if (!view) throw new UsageError("Release not found");
    const { measure, plans, conditions, cost, overlap, pack, staffRules } = view;
    const roles = await measureAccess(s, directory, initiative + "/" + release, person.personId);
    // Bind the intended signature at read time. Retrying a PM save must never sign as owner.
    const signAs = roles.owner && (!roles.pm || measure!.pm) ? "business_owner" : roles.pm ? "pm" : null;
    const access = await scopingAccess(s, directory, person.personId, target);
    const records = access.error ? undefined : await editableRecords(s, initiative, release);
    return { ...view, signAs, ...(records && { records: records.map(({ key, kind, title, fields }) => ({
      key, kind, fields: kind === "scope" ? { scope_state: fields.scope_state } : { title, ...fields },
    })) }), versions: {
      ...(records && { item: {
        new: encode({ id: null }),
        ...Object.fromEntries(records.map(({ key, kind, id, revision }) => [key, encode({ kind, id, expect: revision })])),
      } }),
      ...(pack?.available && { pack: {
        new: encode({ key: null, expected: null }),
        ...Object.fromEntries(pack.items.map(({ key, expected }) => [key, encode({ key, expected })])),
      } }),
      ...(staffRules?.available && { "staff-rule": Object.fromEntries(
        [staffRules.sr1, staffRules.sr4].map(({ rule, revision }) => [rule, encode({ rule, revision })]),
      ) }),
      measure: encode({ revision: measure!.revision, signAs }),
      fallback: encode(plans!.fallbackRevision),
      incident: encode(plans!.incidentRevision),
      conditions: encode(conditions!.revision),
      ...(view.productPrivacy && { "product-privacy": view.productPrivacy.version }),
      cost: encode(cost!.revision),
      ...(overlap && { "pm-overlap": encode({ expected: overlap.expected, fingerprint: overlap.fingerprint }) }),
    } };
  }
  const sign = type === "measure" && (a as { kind?: unknown }).kind === "sign";
  fields(a, ["type", "version", ...(type === "measure" || type === "plan" || type === "item" || type === "pack" || type === "staff-rule" ? ["kind"] : []), ...(sign ? [] : ["data"])]);
  const expected = decode(a.version);
  const data = a.data;
  let result;
  if (type === "item") {
    let input: ScopingInput;
    if (a.kind === "add") {
      fields(expected, ["id"]);
      if (expected.id !== null) throw new UsageError("Use the version from ob project scoping");
      fields(data, ["kind", "fields"]);
      input = { ...target, ...data } as ScopingInput;
    } else if (a.kind === "set") {
      fields(expected, ["kind", "id", "expect"]);
      const key = Object.keys(data ?? {})[0];
      if (key !== "fields" && key !== "resolution" && key !== "open") throw new UsageError("Invalid item change");
      fields(data, [key]);
      input = { ...target, ...expected, fields: {}, ...data } as ScopingInput;
    } else throw new UsageError("Expected add or set");
    let key: string | undefined;
    result = await scopingWrite(s, directory, session, input, value => { key = value; });
    if (result.error) throw new UsageError(result.error);
    return { ok: true, key };
  }
  if (type === "product-privacy") {
    fields(data, ["answer"]);
    result = await writePrivacy(s, session, { ...target, version: a.version as string, answer: data.answer as PrivacyChange["answer"] });
  } else if (type === "pack") {
    fields(expected, ["key", "expected"]);
    if (a.kind !== "record" && a.kind !== "check") throw new UsageError("Expected record or check");
    fields(data, ["key", ...(a.kind === "record" ?
      ["text", "fields", "recipients", "staffRule", "lawfulGround", "reviewer", "requirement", "criterion"] : [])]);
    if (expected.expected === null ? expected.key !== null || a.kind !== "record"
      : typeof expected.expected !== "string" || expected.key !== data.key)
      throw new UsageError("Use the version from ob project scoping");
    result = await writePack(s, session, { ...target, ...data, action: a.kind, expected: expected.expected } as PackInput);
  } else if (type === "staff-rule") {
    fields(expected, ["rule", "revision"]);
    const extra = { record: ["policy"], date: ["applicationEnd"], approve: [], unused: [], delete: ["copy"] };
    if (typeof a.kind !== "string" || !Object.hasOwn(extra, a.kind)) throw new UsageError("Unknown staff rule action");
    fields(data, ["rule", ...extra[a.kind as keyof typeof extra]]);
    if (expected.rule !== data.rule) throw new UsageError("Use the version from ob project scoping");
    result = await writeStaffRule(s, session, { ...target, ...data, action: a.kind, revision: expected.revision } as StaffRuleInput);
  } else if (type === "pm-overlap") {
    fields(expected, ["expected", "fingerprint"]);
    fields(data, ["confirmed", "dueOn"]);
    result = await writeOverlap(s, session, { ...target, expected: expected.expected as number | null,
      fingerprint: expected.fingerprint as string, confirmed: data.confirmed as boolean, dueOn: data.dueOn as string });
  } else if (type === "measure") {
    fields(expected, ["revision", "signAs"]);
    const { revision, signAs } = expected;
    if (typeof revision !== "number") throw new UsageError("Use the version from ob project scoping");
    let change: MeasureChange;
    if (sign) change = { action: signAs === "business_owner" ? "sign_owner" : "sign_pm" };
    else if (a.kind === "define") change = { action: "define", definition: data } as MeasureChange;
    else if (a.kind === "limits") change = { action: "limits", limits: data } as MeasureChange;
    else throw new UsageError("Expected define, limits or sign");
    result = await saveMeasure(s, session, { ...target, revision, ...change });
    if (!result.error && sign) return { ok: true, signedAs: change.action === "sign_owner" ? "business_owner" : "pm" };
  } else {
    if (typeof expected !== "number") throw new UsageError("Use the version from ob project scoping");
    if (type === "plan" && (a.kind === "fallback" || a.kind === "incident")) {
      result = await writePlan(s, session, { ...target, expected, kind: a.kind, plan: data as Record<string, string> });
    } else if (type === "cost") {
      fields(data, ["estimate"]);
      result = await writeCost(s, session, { ...target, expected, estimate: data.estimate as string });
    } else if (type === "conditions") {
      fields(data, ["rows"]);
      result = await writeConditions(s, session, { ...target, expected, rows: data.rows as ConditionsChange["rows"] });
    } else throw new UsageError("Unknown Scoping action");
  }
  if (result.error) throw new UsageError(result.error);
  return { ok: true };
}
