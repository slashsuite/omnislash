import { and, desc, eq } from "drizzle-orm";
import { baselineChecks, validDate } from "../../../platform/state-machine/src/release-checks.ts";
import { decideFlow } from "../../../platform/state-machine/src/release-flow.ts";
import { lockProcess, processRecord } from "./current-process.ts";
import type { Store } from "./db/store.ts";
import { saCalendar } from "./sa-holidays.ts";
import { UsageError } from "./errors.ts";
import { hasOpenHold } from "./held-input.ts";
import { jasperWrite } from "./jasper-write.ts";
import { jasperFacts } from "./release-facts.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { moveRelease } from "./releases.ts";
import { staffStatus, staffCollectionAllowed, stampBaselineAgreement, writeStaffRecord } from "./staff-records.ts";
import { lockStaff, soloPerson, resolveActor, ownsWrite, mayDecide, type StaffDirectory } from "./staff.ts";

type Scope = { initiative: string; release: string; workspace: "test" | "live" };
type Totals = {
  cases: number;
  people: number;
  median: number;
  method: "Timed cases" | "Register timestamps" | "Estimate";
  source: "Work register" | "Team timing log" | "Owner estimate";
  measuredBy: "PM with team" | "Process team";
};
export type BaselineAction =
  ({ type: "totals" } & Totals) | { type: "record" | "approve" | "collect" | "sign" | "agree" };
type Version = { id: string; revision: number; process: number; map: number; staff: number; pmSigned: boolean };
function requireBaseline(ok: unknown, message = "Invalid team totals"): asserts ok {
  if (!ok) throw new UsageError(message);
}
function totals(value: Totals): Totals {
  const { cases, people, median, method, source, measuredBy } = value;
  requireBaseline(
    Number.isSafeInteger(cases) &&
      cases <= 1000000 &&
      Number.isSafeInteger(people) &&
      people >= 1 &&
      (method === "Estimate" || cases >= 2) &&
      people <= cases &&
      Number.isFinite(median) &&
      median > 0 &&
      median <= 1440 &&
      (method === "Estimate"
        ? source === "Owner estimate"
        : (method === "Timed cases" || method === "Register timestamps") &&
          (source === "Work register" || source === "Team timing log")) &&
      (measuredBy === "PM with team" || measuredBy === "Process team"),
  );
  return { cases, people, median, method, source, measuredBy };
}
function clock() {
  return new Date();
}

async function calendar(s: Store, scope: Scope, now: () => Date) {
  if (scope.workspace === "live") return saCalendar(now);
  const confirmed = (await releaseWorkspace(s, scope.initiative, scope.release)) === "test";
  return { now, confirmed, holidays: new Set<string>(), error: null };
}
export async function baselineSnapshot(s: Store, scope: Scope, now = clock) {
  const days = await calendar(s, scope, now);
  const { q, t } = s,
    id = scope.initiative + "/" + scope.release;
  const process = await processRecord(s, id);
  const staff = await staffStatus(s, id, "SR-1", days);
  const hold =
    process.hold || (await hasOpenHold(s, "baseline:" + id)) || (await hasOpenHold(s, "staff-record:" + id + ":SR-1"));
  const allowed =
    !hold &&
    (await staffCollectionAllowed(s, { ...scope, rule: "SR-1", revision: staff.revision }, days));
  const r = t.baselineRevision,
    v = t.baselineSignature;
  const [row] = await q.select().from(r).where(eq(r.release_id, id)).orderBy(desc(r.revision)).limit(1);
  const version: Version = {
    id,
    revision: row?.revision ?? 0,
    process: process.process?.revision ?? 0,
    map: process.revision,
    staff: staff.revision,
    pmSigned: false,
  };
  const signatures = await q
    .select()
    .from(v)
    .where(and(eq(v.release_id, id), eq(v.revision, version.revision)));
  const pm = signatures.find((x) => x.role === "pm"),
    owner = signatures.find((x) => x.role === "business_owner");
  version.pmSigned = !!pm;
  const raw = row ? JSON.parse(row.evidence) : null;
  const evidence =
    raw && validDate(raw.firstCollectionOn)
      ? { ...totals(raw), ...(raw.solo === true && { solo: true as const }), firstCollectionOn: String(raw.firstCollectionOn) }
      : null;
  const current = !!evidence && raw.staffRevision === version.staff && staff.firstUse === evidence.firstCollectionOn;
  const mixed =
    !!pm &&
    (pm.process_revision !== version.process || pm.map_revision !== version.map || pm.staff_revision !== version.staff);
  const facts = {
    ...jasperFacts({ popia: [], questions: [], risks: [], scope: [], requirements: [], criteria: [] }),
    ...process.facts,
    sr1: staff.fact,
    baseline: evidence ? { ...evidence, sample: evidence.cases + " cases, " + evidence.people + " people" } : {},
  };
  const checks = baselineChecks(facts);
  const ready = allowed && current && !mixed && checks.every((c) => c.pass);
  const next = owner
    ? "Continue to Scoping"
    : hold
      ? "Information officer to ask an administrator about the hold"
      : !staff.revision
        ? "PM to record SR-1"
        : !staff.approvedOn
          ? "Information officer to approve SR-1"
          : !staff.usable
            ? "Information officer to review restricted use"
            : days.error
              ? days.error
              : !allowed
                ? "PM and information officer to complete the marked discovery checklist"
                : !staff.firstUse
                  ? "PM to start collection"
                  : !current || mixed
                    ? "PM to save a new baseline version"
                    : !ready
                      ? "Owners to validate the process and map"
                      : !pm
                        ? "PM to sign"
                        : "Business owner to agree";
  return {
    facts,
    checks,
    view: {
      version,
      hold,
      allowed,
      ready,
      next,
      ...(staff.solo && { sr1Solo: true as const }),
      approvedOn: staff.approvedOn ?? null,
      firstUse: staff.firstUse ?? null,
      evidence,
      pm: pm?.signed_at ?? null,
      owner: owner?.signed_at ?? null,
      gaps: checks.flatMap((c) => c.gaps),
    },
  };
}
export async function baselineView(s: Store, scope: Scope, now = clock) {
  return (await baselineSnapshot(s, scope, now)).view;
}

export async function writeBaseline(
  s: Store,
  directory: StaffDirectory,
  { personId }: { personId: number },
  input: Scope & { version: Version; action: BaselineAction },
  clockNow = clock,
) {
  const { initiative, release, workspace, version, action } = structuredClone(input);

  requireBaseline(
    typeof initiative === "string" &&
      typeof release === "string" &&
      (workspace === "test" || workspace === "live") &&
      version &&
      Object.keys(version).length === 6 &&
      action &&
      ["record", "approve", "collect", "totals", "sign", "agree"].includes(action.type) &&
      Object.keys(input).length === 5 &&
      Object.keys(action).length === (action.type === "totals" ? 7 : 1),
    "Invalid baseline request",
  );
  const instant = clockNow();
  const now = () => instant;
  const scope = { initiative, release, workspace },
    releaseId = initiative + "/" + release;
  const days = await calendar(s, scope, now);
  if (days.error && action.type !== "record" && action.type !== "approve") throw new UsageError(days.error);
  const caller = { personId },
    decision = action.type === "agree";
  const data = action.type === "totals" ? totals(action) : null;
  async function current(tx: Store) {
    const person = await lockProcess(tx, scope, personId);
    const p = tx.t.popiaItem;
    await lockIntakeRows(
      tx,
      tx.q
        .select()
        .from(p)
        .where(and(eq(p.initiative, initiative), eq(p.release, release)))
        .orderBy(p.pop_id),
    );
    const state = await baselineSnapshot(tx, scope, now);
    requireBaseline(!state.view.hold, "Resolve the hold first.");
    requireBaseline(
      Object.entries(state.view.version).every(([k, value]) => version[k as keyof Version] === value),
      "Stale evidence. Reload the page.",
    );
    return { ...state, person };
  }
  if (action.type === "record" || action.type === "approve" || action.type === "collect") {
    const command =
      action.type === "record"
        ? {
            action: "record" as const,
            policy: {
              purpose: "Baseline timing only",
              ground: "s11(1)(f)" as const,
              reason: "Case timings are needed to measure team performance",
              readers: "PM and business owner",
              notice: "Brief staff before collection",
              access: "Through the PM",
              correction: "Through the PM for every copy",
              restriction: "Stop use during contests and notify before resuming",
              copies: [crypto.randomUUID(), crypto.randomUUID()],
            },
          }
        : { action: action.type };
    await writeStaffRecord(
      s,
      directory,
      caller,
      { ...scope, rule: "SR-1", revision: version.staff, ...command },
      days,
      async (tx) => {
        const { view } = await current(tx);
        requireBaseline(
          action.type === "record"
            ? !view.version.staff
            : action.type === "approve"
              ? !!view.version.staff
              : !view.firstUse && view.allowed,
          "Check SR-1 and discovery before collection.",
        );
      },
    );
    return;
  }
  await jasperWrite(
    s,
    { directory, now },
    caller,
    {
      name: "baseline." + action.type,
      releaseId,
      target: "baseline:" + releaseId + ":" + version.revision,
      texts: data ?? {},
      ...(decision ? { decision: "agree_baseline" as const } : { owner: "edit_process" as const }),
    },
    async (tx, stamp) => {
      if (data?.people === 1) await lockStaff(tx);
      const { view, facts, person } = await current(tx);
      const actor = await resolveActor(tx, directory, caller, {
        releaseId,
        ...(decision && { decision: "agree_baseline" as const }),
      });
      requireBaseline(
        actor &&
          actor.email === person.email.toLowerCase() &&
          actor.accountable === stamp.accountable &&
          (decision ? mayDecide(actor, "agree_baseline") : ownsWrite(actor, "edit_process")),
        "Current assignment required",
      );
      const at = instant.toISOString();
      requireBaseline(
        view.allowed && view.firstUse && view.approvedOn && view.approvedOn <= view.firstUse,
        "Check SR-1 and discovery before collection.",
      );
      if (data) {
        if (data.people === 1) {
          requireBaseline(await soloPerson(tx, initiative) === actor.email);
          stamp.solo = true;
        }
        await tx.q
          .insert(tx.t.baselineRevision)
          .values({
            release_id: releaseId,
            revision: version.revision + 1,
            evidence: JSON.stringify({ ...data, solo: stamp.solo, firstCollectionOn: view.firstUse, staffRevision: version.staff }),
            recorded_by: stamp.by,
            recorded_at: at,
          });
        return;
      }
      requireBaseline(
        view.ready && (decision ? view.pm : !view.pm),
        "Check evidence and signature order. Reload the page.",
      );
      if (decision) {
        const result = decideFlow(
          "current_process",
          {
            type: "agree_baseline",
            actor: { kind: "person", roles: ["business_owner"], ...(actor.deputy && { deputy: "project" }) },
            on: at.slice(0, 10),
          },
          facts,
        );
        if (!result.ok) throw new UsageError(result.message);
      }
      await tx.q
        .insert(tx.t.baselineSignature)
        .values({
          release_id: releaseId,
          revision: version.revision,
          role: decision ? "business_owner" : "pm",
          process_revision: version.process,
          map_revision: version.map,
          staff_revision: version.staff,
          signed_by: stamp.by,
          signed_at: at,
        });
      if (decision) {
        await stampBaselineAgreement(tx, releaseId, version.staff, at, stamp);
        await moveRelease(tx, releaseId, { fromStage: 2, toStage: 3, at });
      }
    },
  );
}
