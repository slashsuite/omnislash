import { and, eq, like } from "drizzle-orm";
import { validDate } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "./db/store.ts";
import { UsageError } from "./errors.ts";
import { hasOpenHold } from "./held-input.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite, type WriteStamp } from "./jasper-write.ts";
import { popiaAllows } from "./popia.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { lockStaff, soloPerson, ioRouting, mayDecide, resolveActor, type StaffDirectory } from "./staff.ts";

type Rule = "SR-1" | "SR-4";
type Calendar = { now?: () => Date; holidays?: ReadonlySet<string>; confirmed?: boolean };
type Dates = { baselineAgreed?: string; cancel?: string; close?: string; applicationEnd?: string };
type Policy = {
  purpose: string;
  ground: "s11(1)(f)";
  reason: string;
  readers: string;
  notice: string;
  access: string;
  correction: string;
  restriction: string;
  copies: string[];
};
export type Action =
  | { action: "record"; policy: Policy }
  | {
      action:
        | "unused"
        | "approve"
        | "collect"
        | "contest"
        | "notice"
        | "lift"
        | "object"
        | "uphold"
        | "dismiss"
        | "review";
    }
  | { action: "dates"; dates: Dates }
  | { action: "correct" | "delete"; copy: string }
  | { action: "retain"; reason: string; until: string };
type Scope = { initiative: string; release: string; workspace: "live" | "test"; rule: Rule; revision: number };
type Evidence = {
  solo?: boolean;
  applicability: "used" | "unused";
  policy?: Policy;
  declarationRevision?: number;
  endRevision?: number;
  approvedOn?: string;
  approvedApplicationEnd?: string;
  firstUse?: string;
  firstApproval?: string;
  dates: Dates;
  contested?: boolean;
  notified?: boolean;
  objection?: "pending" | "valid";
  corrected: string[];
  deleted: string[];
  retention?: { reason: string; until: string };
  completedOn?: string;
};
const local = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Johannesburg",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
function day(calendar: Calendar) {
  return local.format(calendar.now?.() ?? new Date());
}
function plus(date: string, n: number) {
  return new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
}
function end(rule: Rule, d: Dates) {
  if (rule === "SR-4") return d.applicationEnd;
  return [d.cancel, d.close, d.baselineAgreed && plus(d.baselineAgreed, 90)].filter(validDate).sort()[0];
}
function requireRule(ok: unknown): asserts ok {
  if (!ok) throw new UsageError("Invalid, restricted or stale staff record");
}
function words(value: string) {
  requireRule(typeof value === "string" && value.trim() && value.length <= 500);
  return value.trim();
}
function policy(p: Policy): Policy {
  requireRule(p.ground === "s11(1)(f)" && Array.isArray(p.copies) && p.copies.length && p.copies.length <= 100);
  const copies = Array.from(p.copies);
  requireRule(
    new Set(copies).size === copies.length &&
      copies.every(
        (c) =>
          typeof c === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(c),
      ),
  );
  return {
    purpose: words(p.purpose),
    ground: p.ground,
    reason: words(p.reason),
    readers: words(p.readers),
    notice: words(p.notice),
    access: words(p.access),
    correction: words(p.correction),
    restriction: words(p.restriction),
    copies,
  };
}
function withClose(e: Evidence, rule: Rule, closed: string | null) {
  if (rule === "SR-1" && closed) {
    const date = local.format(new Date(closed));
    if (!e.dates.close || date < e.dates.close) e.dates.close = date;
  }
  return e;
}
async function read(s: Store, id: string, rule: Rule) {
  const t = s.t.staffRecord;
  const r = s.t.initiativeRelease;
  const [row] = await s.q
    .select({ revision: t.revision, evidence: t.evidence, closed: r.closed_at })
    .from(t)
    .innerJoin(r, eq(t.release_id, r.id))
    .where(and(eq(t.release_id, id), eq(t.rule, rule)));
  return {
    revision: row?.revision ?? 0,
    evidence: row ? withClose(JSON.parse(row.evidence), rule, row.closed) : undefined,
  };
}
function evaluate(e: Evidence | undefined, rule: Rule, today: string, held: boolean) {
  const endsOn = e && end(rule, e.dates);
  const expired = !!endsOn && endsOn <= today;
  const approved =
    !!e &&
    validDate(e.approvedOn) &&
    e.approvedOn <= today &&
    (rule !== "SR-4" ||
      e.applicability === "unused" ||
      (validDate(endsOn) && e.approvedApplicationEnd === endsOn));
  const clear = approved && !held && !e.contested && !e.objection && !e.retention;
  const usable =
    clear && e.applicability === "used" && !!e.policy && !expired && !e.completedOn && !e.deleted.length;
  const historical =
    clear &&
    rule === "SR-1" &&
    expired &&
    !!e.completedOn &&
    !!e.firstUse &&
    validDate(e.firstApproval) &&
    e.firstApproval <= e.firstUse &&
    e.firstUse < endsOn;
  const unused = clear && e.applicability === "unused" && !e.firstUse;
  return {
    applicability: e?.applicability ?? "unknown",
    approvedOn: approved ? e.approvedOn : undefined,
    endsOn,
    expired,
    usable,
    historical,
    fact: unused
      ? { used: false }
      : usable || historical
        ? { used: true, approvedOn: e!.approvedOn! }
        : { used: true },
    contested: !!e?.contested,
    objection: e?.objection,
    completedOn: e?.completedOn,
  };
}
const targetFor = (id: string, rule: Rule) => "staff-record:" + id + ":" + rule;
export async function staffStatus(s: Store, id: string, rule: Rule, calendar: Calendar = {}) {
  const { revision, evidence } = await read(s, id, rule);
  return { revision, solo: evidence?.solo, firstUse: evidence?.firstUse, ...evaluate(evidence, rule, day(calendar), await hasOpenHold(s, targetFor(id, rule))) };
}
async function canCollect(s: Store, scope: Scope, stage: number, calendar: Calendar) {
  if (!calendar.confirmed || !calendar.holidays) return false;
  return scope.rule === "SR-4" || (stage === 2 && (await popiaAllows(s, scope, "discovery")).allowed);
}
export async function staffCollectionAllowed(s: Store, scope: Scope, calendar: Calendar = {}) {
  const id = scope.initiative + "/" + scope.release;
  const status = await staffStatus(s, id, scope.rule, calendar);
  const r = s.t.initiativeRelease;
  const [row] = await s.q.select().from(r).where(eq(r.id, id));
  return (
    !!row &&
    row.state === "active" &&
    status.revision === scope.revision &&
    status.usable &&
    (scope.rule === "SR-1" || !!status.endsOn) &&
    (await releaseWorkspace(s, scope.initiative, scope.release)) === scope.workspace &&
    canCollect(s, scope, row.stage, calendar)
  );
}

function transition(old: Evidence | undefined, input: Scope & Action, today: string) {
  const { rule, action } = input;
  const state = evaluate(old, rule, today, false);
  requireRule(!old?.completedOn);
  if (action === "record" || action === "unused") {
    requireRule(!state.expired && !old?.contested && !old?.objection && !old?.retention && !old?.deleted.length);
    const e: Evidence = old ?? { applicability: "unused", dates: {}, corrected: [], deleted: [] };
    delete e.approvedOn;
    delete e.solo;
    delete e.approvedApplicationEnd;
    e.declarationRevision = input.revision;
    if (input.action === "unused") {
      requireRule(!e.firstUse);
      delete e.policy;
      e.applicability = "unused";
    } else {
      requireRule(input.action === "record");
      const next = policy(input.policy);
      requireRule(!e.firstUse || e.policy?.copies.every((c) => next.copies.includes(c)));
      e.policy = next;
      e.applicability = "used";
    }
    return e;
  }
  requireRule(old);
  const e = old;
  switch (action) {
    case "approve":
      requireRule(!e.approvedOn && !state.expired && !e.contested && !e.objection);
      if (rule === "SR-4" && e.applicability === "used") {
        requireRule(validDate(e.dates.applicationEnd));
        e.approvedApplicationEnd = e.dates.applicationEnd;
      }
      e.approvedOn = today;
      delete e.declarationRevision;
      break;
    case "dates": {
      const keys = Object.keys(input.dates) as (keyof Dates)[];
      requireRule(keys.length);
      for (const key of keys) {
        const date = input.dates[key];
        requireRule(
          (rule === "SR-1" ? ["baselineAgreed", "cancel", "close"] : ["applicationEnd"]).includes(key) &&
            validDate(date) &&
            (key !== "baselineAgreed" || date <= today) &&
            (!e.dates[key] || (key !== "applicationEnd" && date < e.dates[key])),
        );
        if (key === "applicationEnd") {
          e.endRevision = input.revision;
          if (e.applicability === "used") {
            delete e.approvedOn;
            delete e.solo;
            delete e.approvedApplicationEnd;
          }
        }
        e.dates[key] = date;
      }
      break;
    }
    case "collect":
      requireRule(state.usable && e.approvedOn && e.approvedOn <= today);
      e.firstUse ??= today;
      e.firstApproval ??= e.approvedOn;
      break;
    case "contest":
      requireRule(e.policy && !e.contested);
      e.contested = true;
      e.corrected = [];
      e.notified = false;
      break;
    case "correct":
      requireRule(
        e.contested &&
          e.policy?.copies.includes(input.copy) &&
          !e.deleted.includes(input.copy) &&
          !e.corrected.includes(input.copy),
      );
      e.corrected.push(input.copy);
      break;
    case "notice":
      requireRule(e.contested && e.policy?.copies.every((c) => e.corrected.includes(c) || e.deleted.includes(c)));
      e.notified = true;
      break;
    case "lift":
      requireRule(e.contested && e.notified);
      e.contested = false;
      break;
    case "object":
      requireRule(e.policy && !e.objection);
      e.objection = "pending";
      break;
    case "uphold":
    case "dismiss":
      requireRule(e.objection === "pending");
      if (action === "uphold") e.objection = "valid";
      else delete e.objection;
      break;
    case "retain":
      requireRule(
        state.expired &&
          e.policy &&
          e.deleted.length < e.policy.copies.length &&
          !e.retention &&
          validDate(input.until) &&
          input.until > today,
      );
      e.retention = { reason: words(input.reason), until: input.until };
      break;
    case "review":
      requireRule(e.retention && e.retention.until <= today);
      delete e.retention;
      break;
    case "delete":
      requireRule(
        state.expired && !e.retention && e.policy?.copies.includes(input.copy) && !e.deleted.includes(input.copy),
      );
      e.deleted.push(input.copy);
      break;
    default:
      throw new UsageError("Unknown staff action");
  }
  if (
    state.expired &&
    e.policy &&
    e.deleted.length === e.policy.copies.length &&
    !e.contested &&
    e.objection !== "pending"
  ) {
    delete e.policy;
    delete e.declarationRevision;
    delete e.endRevision;
    e.corrected = [];
    e.deleted = [];
    e.completedOn = today;
  }
  return e;
}

// Keep identities in the existing write audit only. Each successful command
// stamps its input revision in the target atomically with the rule update.
async function contributed(
  tx: Store,
  target: string,
  revision: number | undefined,
  action: string,
  personId: number,
  email: string,
) {
  requireRule(revision !== undefined);
  const t = tx.t.event;
  const key = target + ":" + revision;
  const rows = await tx.q
    .select({ payload: t.payload })
    .from(t)
    .where(and(eq(t.source, "jasper"), eq(t.type, "jasper.write"), like(t.payload, '%"target":"' + key + '"%')));
  requireRule(rows.length === 1 && rows[0]?.payload);
  const stamp = JSON.parse(rows[0].payload);
  requireRule(
    stamp.target === key &&
      stamp.write === "staff." + action &&
      stamp.session === true &&
      Number.isSafeInteger(stamp.person_id) &&
      typeof stamp.accountable === "string" &&
      stamp.accountable.trim(),
  );
  return stamp.person_id === personId || stamp.accountable.toLowerCase() === email;
}

export async function writeStaffRecord(
  s: Store,
  directory: StaffDirectory,
  { personId }: { personId: number },
  request: Scope & Action,
  calendar: Calendar = {},
  guard?: (tx: Store) => Promise<void>,
) {
  const input = structuredClone(request);
  const { initiative, release, rule, workspace, revision, action } = input;
  requireRule(
    (rule === "SR-1" || rule === "SR-4") &&
      (workspace === "live" || workspace === "test") &&
      Number.isSafeInteger(revision) &&
      typeof action === "string",
  );
  const releaseId = initiative + "/" + release,
    target = targetFor(releaseId, rule),
    caller = { personId };
  const pm = ["record", "unused", "dates", "collect", "contest", "object"].includes(action);
  const decision = action === "approve" ? "approve_staff_record_rule" : "staff_record_expiry";
  let bound: string | undefined;
  async function current(tx: Store) {
    if (action === "approve") await lockStaff(tx);
    const { q, t } = tx;
    const [person] = await lockIntakeRows(
      tx,
      q.select().from(t.signinPerson).where(eq(t.signinPerson.id, personId)),
    );
    const [row] = await lockIntakeRows(
      tx,
      q
        .select({ i: t.initiative, r: t.initiativeRelease })
        .from(t.initiative)
        .innerJoin(t.initiativeRelease, eq(t.initiative.key, t.initiativeRelease.initiative_key))
        .where(and(eq(t.initiative.key, initiative), eq(t.initiativeRelease.id, releaseId))),
    );
    requireRule(
      row && row.i.smoke_run_id === null && (await releaseWorkspace(tx, initiative, release)) === workspace,
    );
    requireRule(person && !(await smokeSubject(tx, personId)));
    if (tx.kind === "postgres") {
      await lockIntakeRows(tx, q.select().from(t.projectRole).where(eq(t.projectRole.initiative_key, initiative)));
      await lockIntakeRows(tx, q.select().from(t.staffRole).where(eq(t.staffRole.email, person.email)));
      await lockIntakeRows(tx, q.select().from(t.staffGrant).where(eq(t.staffGrant.grantee, person.email)));
    }
    const now = calendar.now?.() ?? new Date(),
      at = now.toISOString();
    const { revision: version, evidence } = await read(tx, releaseId, rule);
    requireRule(version === revision);
    const email = person.email.toLowerCase();
    let own = false;
    if (!pm && evidence && !evidence.approvedOn) {
      own = await contributed(
        tx,
        target,
        evidence.declarationRevision,
        evidence.applicability === "used" ? "record" : "unused",
        personId,
        email,
      );
      if (rule === "SR-4" && evidence.applicability === "used" && evidence.dates.applicationEnd) {
        const setEnd = await contributed(tx, target, evidence.endRevision, "dates", personId, email);
        own ||= setEnd;
      }
    }
    const actor = await resolveActor(tx, directory, caller, {
      releaseId,
      at,
      ...(own ? { madeBy: email } : {}),
    });
    requireRule(actor && actor.email === email && (!bound || bound === actor.email));
    bound = actor.email;
    if (pm) requireRule(actor.roles.includes("pm"));
    else {
      if (action === "approve" && own) requireRule(actor.roles.includes("io") && await soloPerson(tx, initiative) === email);
      const route = await ioRouting(tx, directory, at);
      requireRule(mayDecide(actor, decision) && [...route.io, ...route.deputyIo].includes(actor.email));
    }
    if (["record", "unused", "approve", "collect"].includes(action)) {
      requireRule(row.r.state === "active" && !(await hasOpenHold(tx, target)));
      if (action === "collect") {
        if (rule === "SR-1")
          await lockIntakeRows(
            tx,
            q
              .select()
              .from(t.popiaItem)
              .where(and(eq(t.popiaItem.initiative, initiative), eq(t.popiaItem.release, release)))
              .orderBy(t.popiaItem.pop_id),
          );
        requireRule(
          (rule === "SR-1" || evidence?.dates.applicationEnd) &&
            (await canCollect(tx, input, row.r.stage, calendar)),
        );
      }
    }

    await guard?.(tx);
    const next = transition(evidence, input, local.format(now));
    if (action === "approve" && own) next.solo = true;
    return next;
  }
  await s.txn("check staff record", current);
  const texts =
    input.action === "record"
      ? { ...policy(input.policy), copies: undefined }
      : input.action === "retain"
        ? { reason: input.reason }
        : {};
  await jasperWrite(
    s,
    { directory, ...(calendar.now ? { now: calendar.now } : {}) },
    caller,
    {
      name: "staff." + action,
      target: target + ":" + revision,
      releaseId,
      texts,
      ...(pm ? {} : { decision }),
      checkScreening: async (tx) => {
        await current(tx);
      },
    },
    async (tx, stamp) => {
      const next = await current(tx);
      if (action === "approve" && next.solo) stamp.solo = true;
      const evidence = JSON.stringify(next);
      const t = tx.t.staffRecord;
      const values = { revision: revision + 1, evidence };
      if (!revision) await tx.q.insert(t).values({ ...values, release_id: releaseId, rule });
      else
        await tx.q
          .update(t)
          .set(values)
          .where(and(eq(t.release_id, releaseId), eq(t.rule, rule)));
    },
  );
}

function overdue(start: string, today: string, holidays: ReadonlySet<string>) {
  let count = 0;
  for (let d = plus(start, 1); d <= today; d = plus(d, 1)) {
    if (![0, 6].includes(new Date(d).getUTCDay()) && !holidays.has(d) && ++count > 5) return true;
  }
  return false;
}
export async function staffWorkList(
  s: Store,
  directory: StaffDirectory,
  { personId }: { personId: number },
  calendar: Calendar,
) {
  const now = calendar.now?.() ?? new Date(),
    today = local.format(now),
    at = now.toISOString();
  const actor = await resolveActor(s, directory, { personId }, { at });
  const route = await ioRouting(s, directory, at);
  requireRule(
    actor &&
      !(await smokeSubject(s, personId)) &&
      mayDecide(actor, "staff_record_expiry") &&
      [...route.io, ...route.deputyIo].includes(actor.email),
  );
  const t = s.t.staffRecord,
    r = s.t.initiativeRelease;
  const rows = await s.q.select({ record: t, closed: r.closed_at }).from(t).innerJoin(r, eq(t.release_id, r.id));
  return rows.flatMap(({ record: { release_id, rule, revision, evidence }, closed }) => {
    const e = withClose(JSON.parse(evidence), rule, closed);
    const due = end(rule, e.dates);
    if (!e.policy || e.completedOn) return [];
    const expiry =
      due && due <= today
        ? { due, overdue: calendar.holidays ? overdue(due, today, calendar.holidays) : null }
        : null;
    if (!expiry && !e.contested && e.objection !== "pending") return [];
    return [
      {
        releaseId: release_id,
        rule,
        revision,
        expiry,
        objection: e.objection,
        contested: !!e.contested,
        notified: !!e.notified,
        retention: e.retention && { ...e.retention, reviewDue: e.retention.until <= today },
        copies: e.policy.copies.map((copy) => ({
          copy,
          deleted: e.deleted.includes(copy),
          corrected: e.corrected.includes(copy),
        })),
      },
    ];
  });
}

// Caller holds the release lock inside the audited agreement transaction.
export async function stampBaselineAgreement(tx: Store, id: string, revision: number, at: string, stamp: WriteStamp) {
  const record = await read(tx, id, "SR-1");
  const e = record.evidence;
  const today = local.format(new Date(at));
  requireRule(
    record.revision === revision &&
      e?.firstUse &&
      evaluate(e, "SR-1", today, await hasOpenHold(tx, targetFor(id, "SR-1"))).usable,
  );
  if (!e.dates.baselineAgreed || today < e.dates.baselineAgreed) e.dates.baselineAgreed = today;
  const t = tx.t.staffRecord;
  await tx.q
    .update(t)
    .set({ revision: revision + 1, evidence: JSON.stringify(e) })
    .where(and(eq(t.release_id, id), eq(t.rule, "SR-1"), eq(t.revision, revision)));
  await tx.q.insert(tx.t.event).values({
    ts: at, source: "jasper", type: "jasper.write", actor: stamp.by,
    payload: JSON.stringify({
      write: "staff.baselineAgreed", target: targetFor(id, "SR-1") + ":" + revision,
      session: stamp.session, person_id: stamp.personId, accountable: stamp.accountable,
    }),
  });
}

export async function staffRuleDetail(s: Store, id: string, rule: Rule, person: { personId: number; email: string }, calendar: Calendar = {}) {
  const { revision, evidence: e } = await read(s, id, rule);
  const target = targetFor(id, rule);
  const held = await hasOpenHold(s, target);
  let own = false;
  if (e && !e.approvedOn && !e.completedOn) {
    own = await contributed(s, target, e.declarationRevision, e.applicability === "used" ? "record" : "unused", person.personId, person.email);
    if (rule === "SR-4" && e.applicability === "used" && e.dates.applicationEnd)
      own ||= await contributed(s, target, e.endRevision, "dates", person.personId, person.email);
  }
  const p = e?.policy;
  const policy = p && { purpose: p.purpose, reason: p.reason, ground: p.ground, readers: p.readers,
    notice: p.notice, access: p.access, correction: p.correction, restriction: p.restriction };
  return { revision, solo: e?.solo, firstUse: e?.firstUse, ...evaluate(e, rule, day(calendar), held), held, own,
    retained: !!e?.retention, applicationEnd: e?.dates.applicationEnd, policy,
    copies: (p?.copies ?? []).map(id => ({ id, deleted: e!.deleted.includes(id) })) };
}
