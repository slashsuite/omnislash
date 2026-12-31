import { readProductPrivacy, saveProductPrivacy } from "../src/scoping-privacy.ts";
import { compareSnapshot, freezeRelease, listSnapshots, showSnapshot } from "../src/package-snapshot.ts";
import { reviewPopia } from "../src/popia-review.ts";
import { lastRefusal, refusePlan, scopedGateView, snapshotChecks } from "../src/scoped-gate.ts";
import { sign, signedFor } from "../src/snapshot-signature.ts";
import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { planAdd, planSet } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { writeMeasure } from "../src/measure-definition.ts";
import { createItem } from "../src/items.ts";
import { observeDocument } from "./pack-v2-story.ts";
import { packV2, writePackV2 } from "../src/pack-v2.ts";
import { POPIA } from "../src/popia.ts";
import { createInitiative, openRelease } from "../src/releases.ts";
import { readScopingConditions, saveScopingConditions } from "../src/scoping-conditions.ts";
import { saveScopingCost } from "../src/scoping-cost.ts";
import { assignEvidence, confirmEvidence } from "../src/scoping-evidence.ts";
import { loadScoping } from "../src/scoping-facts.ts";
import { scopingEdit } from "../src/scoping-guard.ts";
import { readScopingOverlap, saveScopingOverlap } from "../src/scoping-overlap.ts";
import { saveScopingPack } from "../src/scoping-pack.ts";
import { ensureTracker, trackerId } from "../src/scoping-plan.ts";
import { saveScopingPlan } from "../src/scoping-plans.ts";
import { appointGrant, assignProjectRole, bootstrapCeo, setCompanyRole } from "../src/staff.ts";
import { ceo, sponsor } from "./staff-story.ts";

const directory = { employment: async () => "active" as const };

export async function freezeFixture(s: Store, workspace: "live" | "test", browser = false) {
  if (!browser) await bootstrapCeo(s, directory, ceo);
  const { key: initiative } = await createInitiative(s, { title: "Dispatch review", business: "Stock", workspace });
  const target = { initiative, release: "R1", workspace };
  const { id } = await openRelease(s, initiative, { stage: 3 });
  async function login(name: string, email = (name + "-" + initiative).toLowerCase() + "@example.test") {
    const token = email.split("@")[0]!;
    const personId = await createSigninSession(s, { google_sub: email, email, name, hd: "example.test" }, token);
    return { personId, email, token };
  }
  const pm = await login("Manager"), owner = await login("Owner"), io = await login("Officer");
  const architect = await login("Architect"), viewer = await login("Viewer");
  await setCompanyRole(s, directory, ceo, "pm", pm.email);
  await setCompanyRole(s, directory, ceo, "io", io.email);
  await setCompanyRole(s, directory, ceo, "architect", architect.email);
  await assignProjectRole(s, directory, ceo, initiative, "sponsor", sponsor);
  await assignProjectRole(s, directory, sponsor, initiative, "business_owner", owner.email);
  await assignProjectRole(s, directory, sponsor, initiative, "pm", pm.email);
  await appointGrant(s, directory, owner.email, { kind: "fallback_owner", releaseId: id, grantee: viewer.email });
  await ensureTracker(s, workspace);
  const plan = { initiative, release: "R1", project: trackerId(workspace) };
  await planAdd(s, { ...plan, kind: "scope", title: "Dispatch", scope_state: "in" });
  await planAdd(s, { ...plan, kind: "requirement", title: "Show counts", priority: "must", scope: "S1", owner: "Team", step: 1 });
  await planAdd(s, { ...plan, kind: "criterion", title: "Count matches", covers: "F1" });
  const question = await planAdd(s, { ...plan, kind: "question", title: "Which delivery window?", blocking: false,
    owner: "Team", due: "2031-05-01", test: "AC1" });
  await s.q.insert(s.t.popiaItem).values(Object.keys(POPIA).map(pop_id => ({
    initiative, release: "R1", pop_id, decision: "not_applicable", applicable: 0, reason: "Synthetic counts",
  })));
  await s.q.insert(s.t.staffRecord).values((["SR-1", "SR-4"] as const).map(rule => ({ release_id: id, rule, revision: 1,
    evidence: JSON.stringify({ applicability: "unused", approvedOn: "2025-01-01", dates: {}, corrected: [], deleted: [] }) })));
  const view = async () => (await loadScoping(s, initiative, "R1", pm.personId, () => directory, directory))!;
  async function measures(revision: number, register: string) {
    await writeMeasure(s, directory, pm, { ...target, revision, action: "define", definition: {
      register, countRule: "Once", exclusions: [], qualityLimits: ["No duplicates"], sample: "All orders",
      savingsFormula: "Time saved times rate", measures: [{ key: "Time", unit: "min" }],
    } });
    const day = { success: { op: "<", value: 5 + revision }, failure: { op: ">=", value: 9 } } as const;
    await writeMeasure(s, directory, owner, { ...target, revision: revision + 1, action: "limits",
      limits: [{ key: "Time", day30: day, day90: day }] });
    await writeMeasure(s, directory, pm, { ...target, revision: revision + 2, action: "sign_pm" });
    await writeMeasure(s, directory, owner, { ...target, revision: revision + 2, action: "sign_owner" });
  }
  await measures(0, "Orders");
  await saveScopingPlan(s, directory, pm.personId, { ...target, kind: "fallback", expected: 0,
    plan: { action: "Use paper", level: "Branch", afterStepThree: "Reconcile", owner: viewer.email } });
  await saveScopingPlan(s, directory, pm.personId, { ...target, kind: "incident", expected: 0, plan: {
    responsibleParty: "Branch", io: "Officer", deputyIo: "Deputy", operator: "Clerk",
    contain: "Disconnect", preserveEvidence: "Keep logs", routeToIo: "Call officer", noticeDecision: "Assess impact",
  } });
  await saveScopingCost(s, directory, architect.personId, { ...target, expected: 0, estimate: "Two days" });
  async function pack(key: string, expected: string | null, text: string) {
    const revision = await saveScopingPack(s, directory, pm.personId, { ...target, action: "record", key, expected,
      text, fields: ["Count"], recipients: ["Warehouse"], lawfulGround: "Consent", staffRule: "not_applicable",
      reviewer: "Dispatch", requirement: { key: "F1", revision: 1 }, criterion: { key: "AC1", revision: 1 } });
    await saveScopingPack(s, directory, io.personId, { ...target, key, expected: revision, action: "check" });
    return revision;
  }
  const claim = await pack("C-1", null, "Count stock");
  await pack("P-1", null, "Check orders");
  const conditions = await readScopingConditions(s, id, await packV2(s, target));
  await saveScopingConditions(s, directory, pm.personId, { ...target, expected: 0, rows: conditions.rows.map(row =>
    ({ ...row, owner: "Team", evidence: "Report", passRule: "Matches", validity: "Today" })) });
  const { fingerprint, today } = (await view()).overlap!;
  await saveScopingOverlap(s, directory, pm.personId, { ...target, expected: null, fingerprint, confirmed: true, dueOn: today });
  for (const key of ["C-1", "P-1"]) await assignEvidence(s, directory, pm.personId, {
    ...target, key, ownerPersonId: pm.personId, expected: 0, inputs: [{ store: "question", key: question.key }],
  });
  async function confirm() {
    for (const { key, seq, expected, inputs } of (await view()).evidence!.rows)
      await confirmEvidence(s, directory, pm.personId, { ...target, key, seq, expected, inputs });
  }
  const edit = () => planSet(s, question.id, { expect: 1, title: "Which morning window?" });
  return { id, target, pm, owner, io, viewer, architect, view, confirm, edit, measures, pack, claim, login };
}

// Each mutation lives only for its refusal case. Use the same real reader and transaction on both engines.
async function isolated(s: Store, run: (tx: Store) => Promise<void>) {
  const reset = new Error("Reset fixture");
  try {
    await s.txn("freeze case", async tx => { await run(tx); throw reset; });
  } catch (error) {
    if (error !== reset) throw error;
  }
}

function traceReads(s: Store) {
  const reads: { sql: string; params: unknown[]; rows: Record<string, unknown>[] }[] = [];
  const q = Object.create(s.q) as Store["q"];
  q.select = new Proxy(s.q.select, {
    apply(select, _, args) {
      const builder = Reflect.apply(select, s.q, args);
      const from = builder.from.bind(builder);
      builder.from = (table: unknown) => {
        const query = from(table);
        const execute = query.execute.bind(query);
        query.execute = async () => {
          const rows = await execute();
          reads.push({ ...query.toSQL(), rows });
          return rows;
        };
        return query;
      };
      return builder;
    },
  });
  return { store: { ...s, q }, reads };
}

async function scopedReads(s: Store, initiative: string, live: string, personId: number, snapshot: string) {
  const { event, initiativeRelease: releases, popiaItem } = s.t;
  const id = initiative + "/R1";
  const similar = initiative + "0";
  await createInitiative(s, { key: similar, workspace: "test", title: "Similar", business: "Other" });
  await openRelease(s, live);
  await openRelease(s, similar);
  const sibling = await openRelease(s, initiative);
  await s.q.insert(popiaItem).values([live, similar, initiative].map(key => ({
    initiative: key, release: key === initiative ? "R2" : "R1", pop_id: "POP-1", discovery: 1, reason: key,
  })));
  const [refusal] = await s.q.select().from(event).where(eq(event.type, "release.refused"));
  const [proof] = await s.q.select().from(event).where(eq(event.type, "scoping.overlap"));
  const { ts, actor } = refusal!;
  const { checkId, fingerprint } = JSON.parse(proof!.payload!);
  const add = (type: string, payloads: unknown[]) => s.q.insert(event).values(payloads.map(data => ({
    source: "jasper", type, ts, actor, payload: typeof data === "string" ? data : JSON.stringify(data),
  })));
  const refused = { release: id, snapshot, reason: "Other" };
  const overlap = { release: id, checkId, fingerprint };
  await add("release.refused", ["{", null, { ...refused, release: live + "/R1" },
    { ...refused, release: sibling.id }, { ...refused, snapshot: snapshot + "0" }, { ...refused, snapshot: 1 }]);
  await add("scoping.overlap", ["{", null, { ...overlap, release: live + "/R1", checkId: checkId + 99 }]);

  if (s.kind === "sqlite") await add("scoping.overlap", [JSON.stringify(overlap) + "\0junk"]);
  const { store, reads } = traceReads(s);
  const view = await loadScoping(store, initiative, "R1", personId, () => directory, directory);
  const last = await lastRefusal(store, id);
  const [releaseRead, initiativeRead] = reads;
  expect(releaseRead!.params).toEqual([initiative, id]);
  expect(releaseRead!.rows).toEqual([{ id, stage: 3, state: "active", stage_entered_at: expect.any(String) }]);
  expect(initiativeRead!.params).toEqual([initiative]);
  expect(initiativeRead!.rows).toEqual([{ title: "Dispatch review", business: "Stock", smoke_run_id: null }]);
  const popia = reads.find(read => read.sql.includes('from "popia_item"'))!;
  expect(popia.params).toEqual([initiative, "R1"]);
  expect(popia.rows).toHaveLength(14);
  for (const row of popia.rows) expect(row).toEqual({ key: expect.any(String), discovery: 0, decision: "not_applicable" });
  expect(view!.popia.map(row => row.key)).toEqual(Array.from({ length: 14 }, (_, i) => "POP-" + (i + 1)));
  expect(view!.plans!.canEdit).toBe(true);
  expect(view!.freeze).toMatchObject({ frozen: false, latest: 1 });
  expect(view!.overlap!.reason).toBeNull();
  expect(last).toEqual({ reason: "Clarify timing", date: ts });
  const proofs = reads.filter(read => read.params.includes("scoping.overlap"));
  expect(proofs).toHaveLength(1);
  expect(proofs[0]!.rows).toEqual([{ actor: proof!.actor, ts: proof!.ts, payload: proof!.payload }]);
  const refusals = reads.filter(read => read.params.includes("release.refused"));
  expect(refusals.some(read => read.rows[0]?.date === ts)).toBe(true);
  expect(refusals.some(read => !read.rows[0]?.date)).toBe(true);
  for (const read of refusals) {
    expect(read.rows).toHaveLength(1);
    expect(read.rows[0]!.payload).toBe(refusal!.payload);
  }

  const control = traceReads(s);
  const liveView = await loadScoping(control.store, live, "R1", personId, () => directory, directory);
  expect(liveView!.header.title).toBe("Other");
  expect(liveView!.plans!.canEdit).toBe(false);
  expect(liveView!.popia).toEqual([{ key: "POP-1", discovery: true, decision: "open" }]);
  expect(control.reads[0]!.rows).toMatchObject([{ id: live + "/R1" }]);
  expect(control.reads.find(read => read.sql.includes('from "popia_item"'))!.rows)
    .toEqual([{ key: "POP-1", discovery: 1, decision: null }]);
  const liveId = live + "/R1";
  const liveSibling = await openRelease(s, live);
  const other = await createInitiative(s, { workspace: "live", title: "Another", business: "Other" });
  const otherRelease = await openRelease(s, other.key);
  const liveScope = await readScopingOverlap(s, live, "R1", ts);
  const [liveCheck] = await s.q.insert(s.t.overlapCheck).values({
    release_id: liveId, stage: "scoping", recorded_by: proof!.actor!, checked_on: liveScope.today, due_on: liveScope.today,
  }).returning();
  const liveData = { release: liveId, checkId: liveCheck!.id, fingerprint: liveScope.fingerprint };
  const [liveProof] = await s.q.insert(event).values({
    source: "jasper", type: "scoping.overlap", ts, actor: proof!.actor, payload: JSON.stringify(liveData),
  }).returning();
  const deep = JSON.parse("[".repeat(1001) + "0" + "]".repeat(1001));
  for (const [key, local, data, opposite, second, another] of [
    [initiative, proof!, overlap, liveId, sibling.id, similar + "/R1"],
    [live, liveProof!, liveData, id, liveSibling.id, otherRelease.id],
  ] as const) {
    async function verify(valid: boolean) {
      const trace = traceReads(s);
      const result = await readScopingOverlap(trace.store, key, "R1", ts);
      expect(result.overlapOn).toBe(valid ? local.ts.slice(0, 10) : null);
      expect(trace.reads.filter(read => read.params.includes("scoping.overlap")).map(read => read.rows))
        .toEqual([valid ? [{ actor: local.actor, ts: local.ts, payload: local.payload }] : []]);
    }
    async function duplicate(value: unknown, valid: boolean) {
      const [extra] = await add("scoping.overlap", [value]).returning({ id: event.id });
      await verify(valid);
      await s.q.delete(event).where(eq(event.id, extra!.id));
      await verify(true);
    }
    await verify(true);
    await duplicate({ ...data, release: opposite, extra: deep }, true);
    await duplicate({ ...data, checkId: String(data.checkId) }, true);
    await duplicate({ ...data, checkId: true }, true);
    await duplicate(data, false);
    const [badActor] = await s.q.insert(event).values({
      source: "jasper", type: "scoping.overlap", ts, actor: "unknown", payload: JSON.stringify({ ...data, release: second }),
    }).returning();
    await verify(false);
    await s.q.delete(event).where(eq(event.id, badActor!.id));
    await verify(true);
    await duplicate({ ...data, release: second, fingerprint: "stale" }, false);
    await duplicate({ ...data, release: another }, false);
    await duplicate(`{"release":"${second}","release":"${opposite}","checkId":${data.checkId}}`, true);
    await duplicate(`{"release":"${opposite}","release":"${second}","checkId":${data.checkId}}`, false);
    for (const release of [undefined, null, 1, {}, "bogus", key + "/R99", opposite]) {
      const unowned = { ...data, release };
      await duplicate(unowned, true);
      await s.q.update(event).set({ payload: JSON.stringify(unowned) }).where(eq(event.id, local.id));
      await verify(false);
      await s.q.update(event).set({ payload: local.payload }).where(eq(event.id, local.id));
    }
    const owners = s.t.initiative;
    const misplaced = key === initiative ? other.key : similar;
    const workspace = key === initiative ? "test" : "live";
    await s.q.update(owners).set({ workspace }).where(eq(owners.key, misplaced));
    await duplicate({ ...data, release: misplaced + "/R1" }, true);
    await s.q.update(owners).set({ workspace: workspace === "test" ? "live" : "test" }).where(eq(owners.key, misplaced));
    await s.q.update(releases).set({ seq: 9 }).where(eq(releases.id, second));
    await duplicate({ ...data, release: second }, true);
    await s.q.update(releases).set({ seq: 2 }).where(eq(releases.id, second));
    await s.q.update(releases).set({ seq: 9 }).where(eq(releases.id, data.release));
    expect((await readScopingOverlap(s, key, "R1", ts)).overlapOn).toBeNull();
    await s.q.update(releases).set({ seq: 1 }).where(eq(releases.id, data.release));
    await verify(true);
    if (key === initiative) {
      // JSON.parse rounds this just above the midpoint to 1, SQLite rounds down.
      const fractional = `{"release":"${second}","checkId":999999999999999944488848768742172978818416595458984376e-54}`;
      expect(JSON.parse(fractional).checkId).toBe(checkId);
      await duplicate(fractional, false);
      await duplicate({ ...data, release: second, extra: "\0" }, false);
      await duplicate({ ...data, release: second, extra: deep }, false);
    }
  }

  await s.q.update(releases).set({ initiative_key: similar }).where(eq(releases.id, sibling.id));
  await add("scoping.overlap", [{ ...overlap, release: sibling.id }]);
  expect((await readScopingOverlap(s, initiative, "R1", ts)).overlapOn).toBe(proof!.ts.slice(0, 10));
  for (const [key, release] of [[initiative, "R2"], [similar, "R2"], [initiative, "R10"], [initiative + "1", "R1"]] as const) {
    const missing = traceReads(s);
    expect(await loadScoping(missing.store, key, release, personId)).toBeNull();
    expect(missing.reads.map(read => read.rows)).toEqual([[]]);
  }

  await s.q.update(event).set({ ts: "2000-01-01T00:00:00.000Z" }).where(eq(event.id, refusal!.id));
  expect(await scopingEdit(s, id)).toEqual({ editable: false, frozen: true });
  expect(await lastRefusal(s, id)).toBeUndefined();
  await add("release.refused", [refused, { ...refused, reason: "  Newest  ", extra: "\0" }, { ...refused, reason: " " }]);
  await s.q.insert(event).values({ source: "jasper", type: "release.refused", ts, actor: "unknown", payload: JSON.stringify(refused) });
  expect(await lastRefusal(s, id)).toEqual({ reason: "Newest", date: ts });

  await add("release.refused", [{ ...refused, reason: "Deep", extra: deep }, "{".repeat(2100)]);
  expect(await lastRefusal(s, id)).toEqual({ reason: "Deep", date: ts });
  for (const patch of [{ actor: "unknown" }, { ts: "2000-01-01T00:00:00.000Z" },
    { payload: JSON.stringify({ ...overlap, fingerprint: "stale" }) }]) {
    await s.q.update(event).set(patch).where(eq(event.id, proof!.id));
    expect((await readScopingOverlap(s, initiative, "R1", ts)).overlapOn).toBeNull();
    await s.q.update(event).set({ actor: proof!.actor, ts: proof!.ts, payload: proof!.payload }).where(eq(event.id, proof!.id));
  }
  const d = s.t.planningDetail;
  const [scope] = await s.q.update(d).set({ revision: 2 }).where(eq(d.kind, "scope")).returning();
  const history = (revision: number) => s.q.insert(event).values({
    source: "jasper", type: "scope.changed", ts, actor, item_id: scope!.item_id,
    payload: JSON.stringify({ release: sibling.id, revision, key: scope!.key }),
  });
  await history(1);
  const moved = await readScopingOverlap(s, initiative, "R1", ts);
  expect(moved.blocked).toBeNull();
  expect(moved.overlapOn).toBeNull();
  await history(2);
  expect((await readScopingOverlap(s, initiative, "R1", ts)).blocked).toBe("Scope history is invalid.");
}

export async function freezeStory(s: Store) {
  const { id, target, pm, owner, io, viewer, architect, view, confirm, edit, measures, pack, claim, login } =
    await freezeFixture(s, "test");
  const { initiativeRelease: r, planningDetail: d, popiaItem: p, scopingRecord: a, item, event, snapshotItem } = s.t;
  const input = { ...target, latest: 0 };
  const freeze = (tx = s, person = pm, data = input) => freezeRelease(tx, directory, person.personId, data);
  const counts = async (tx: Store) => ({
    stage: (await tx.q.select().from(r).where(eq(r.id, id)))[0]!.stage,
    snapshots: (await listSnapshots(tx, id)).length,
    documents: (await tx.q.select().from(item).where(eq(item.type, "reference"))).length,
    events: (await tx.q.select().from(event).where(eq(event.type, "jasper.write"))).length,
  });
  async function refused(tx: Store, message: string, person = pm, data = input) {
    const before = await counts(tx);
    await expect(freeze(tx, person, data)).rejects.toThrow(message);
    expect(await counts(tx)).toEqual(before);
  }
  await refused(s, "Evidence");
  await refused(s, "Decision role", io);
  await confirm();
  const ready = await view();
  expect(ready.checks.filter(c => !c.pass)).toEqual([]);
  expect(ready.freeze).toMatchObject({ latest: 0, canFreeze: true, missing: [] });
  await isolated(s, async tx => {
    await ensureTracker(tx, "live");
    const doc = await createItem(tx, { type: "reference", projectId: trackerId("test"), title: "Notice" });
    const key = "C-1";
    const revision = await writePackV2(tx, directory, pm.personId, { ...target, key, action: "record", expected: claim,
      record: { text: "Notify applicants", lawfulGround: "Consent", fields: ["Address"], recipients: ["Dispatch"],
        reviewer: "Dispatch lead", staffRule: "not_applicable", evidence: {
          kind: "document", designated: true, document: doc, version: 1,
          condition: { key: "notice", step: 1, document: doc, version: 1, check: "exists_before_real_access" },
        } } });
    await writePackV2(tx, directory, io.personId, { ...target, key, expected: revision, action: "check" });
    const conditions = await readScopingConditions(tx, id, await packV2(tx, target));
    await saveScopingConditions(tx, directory, pm.personId, { ...target, expected: conditions.revision,
      rows: conditions.rows.map(row => ({ ...row, owner: "Team", evidence: "Report", passRule: "Matches", validity: "Today" })) });

    for (const index of [0, 1]) {
      const probe = observeDocument(tx, doc, async (handle, n) => {
        if (n === index) await handle.q.update(item).set({ project_id: trackerId("live") }).where(eq(item.id, doc));
      });
      const before = await counts(tx);
      await expect(freeze(probe.store)).rejects.toThrow(index ? "package changed" : "Open checks");
      expect(await counts(tx)).toEqual(before);
      expect(probe.reads).toHaveLength(index + 1);
      const last = probe.reads[index]!;
      expect(last.transaction).toBe(true);
      expect(last.sql.includes("for update")).toBe(index === 1 && s.kind === "postgres");
      expect(last.rows).toEqual([]);
      expect(probe.history).toEqual([]);
      expect(probe.writes).toEqual([]);
      await tx.q.update(item).set({ project_id: trackerId("test") }).where(eq(item.id, doc));
    }
    const allowed = observeDocument(tx, doc);
    expect((await freeze(allowed.store)).n).toBe(1);
    expect(allowed.reads.map(r => r.rows)).toEqual([[{ revisions: 0 }], [{ id: doc }], [{ revisions: 0 }]]);
    expect(allowed.reads[1]!.sql.includes("for update")).toBe(s.kind === "postgres");
  });
  const cases: [string, (tx: Store) => PromiseLike<unknown>][] = [
    ["check-1", tx => tx.q.update(d).set({ blocking: 1 }).where(eq(d.kind, "question"))],
    ["check-2", tx => tx.q.update(d).set({ scope_state: "proposed" }).where(eq(d.kind, "scope"))],
    ["check-3", tx => tx.q.update(d).set({ covers: null }).where(eq(d.kind, "criterion"))],
    ["check-4", tx => tx.q.update(d).set({ owner: null }).where(eq(d.kind, "requirement"))],
    ["check-5", tx => tx.q.delete(tx.t.measureSignature)],
    ["check-6", tx => tx.q.update(p).set({ decision: "adverse" })],
    ["check-7", tx => tx.q.delete(tx.t.packReview)],
    ["check-8", tx => tx.q.delete(tx.t.staffRecord)],
    ["check-9", tx => tx.q.delete(a).where(eq(a.kind, "incident"))],
    ["check-10", tx => tx.q.delete(a).where(eq(a.kind, "condition"))],
    ["overlap", tx => tx.q.delete(event).where(eq(event.type, "scoping.overlap"))],
    ["recheck", tx => tx.q.update(d).set({ revision: 2 }).where(eq(d.kind, "question"))],
    ["cost", tx => tx.q.delete(a).where(eq(a.kind, "cost"))],
  ];
  for (const [key, mutate] of cases) await isolated(s, async tx => {
    await mutate(tx);
    await refused(tx, ready.checks.find(c => c.id === key)!.label);
  });
  for (const mutation of [
    (tx: Store) => tx.q.delete(p),
    (tx: Store) => tx.q.delete(p).where(eq(p.pop_id, "POP-1")),
    (tx: Store) => tx.q.update(d).set({ scope_state: "out" }).where(eq(d.kind, "scope")),
    (tx: Store) => tx.q.delete(d).where(eq(d.kind, "requirement")),
  ]) await isolated(s, async tx => {
    await mutation(tx);
    const changed = await loadScoping(tx, target.initiative, target.release, pm.personId, () => directory, directory);
    expect(changed!.freeze!.missing.length).toBeGreaterThan(0);
    await refused(tx, changed!.checks.some(c => !c.pass) ? "Open checks" : changed!.freeze!.missing[0]!);
  });
  for (const person of [owner, architect, await login("Sponsor", sponsor), viewer]) await refused(s, "Decision role", person);
  await setCompanyRole(s, directory, ceo, "pm", viewer.email);
  await refused(s, "Decision role", viewer);
  const other = await createInitiative(s, { title: "Other", business: "Warehouse" });
  await assignProjectRole(s, directory, ceo, other.key, "sponsor", sponsor);
  await assignProjectRole(s, directory, sponsor, other.key, "pm", viewer.email);
  await refused(s, "Decision role", viewer);
  const grant = { kind: "deputy", releaseId: id, role: "pm", grantee: viewer.email, endsAt: "2099-01-01T00:00:00Z" } as const;
  await appointGrant(s, directory, pm.email, { ...grant, decisions: ["define_measure"] as const });
  await refused(s, "Decision role", viewer);
  await refused(s, "Reload", pm, { ...input, workspace: "live" });
  await refused(s, "Reload", pm, { ...input, latest: 1 });
  await isolated(s, async tx => {
    await tx.q.update(tx.t.project).set({ display_name: "Unrelated tracker" });
    await refused(tx, "Reload");
  });
  // A confirmation that changes after the initial decision lookup must fail inside the transaction.
  const stale: Store = { ...s, txn: (what, body) => s.txn(what, async tx => {
    await tx.q.update(d).set({ revision: 2 }).where(eq(d.kind, "question"));
    return body(tx);
  }) };
  await refused(stale, "Evidence");
  for (const patch of [{ stage: 2 }, { state: "paused" }, { state: "closed" }] as const)
    await isolated(s, async tx => {
      await tx.q.update(r).set(patch);
      await refused(tx, "Reload");
    });
  await isolated(s, async tx => {
    await tx.q.update(tx.t.signinPerson).set({ google_sub: "jasper-smoke" }).where(eq(tx.t.signinPerson.id, pm.personId));
    await refused(tx, "Reload");
  });
  await isolated(s, async tx => {
    await tx.q.update(tx.t.initiative).set({ smoke_run_id: "synthetic" });
    await refused(tx, "Reload");
  });

  // Fail the stage update after the snapshot insert, leaving the transaction manager intact.
  const failing: Store = { ...s, txn: (what, body) => s.txn(what, tx => {
    const q = new Proxy(tx.q, { get(db, prop) {
      if (prop !== "update") return Reflect.get(db, prop);
      return (table: typeof r) => {
        const update = db.update(table);
        return { set(values: { stage?: unknown }) {
          if (table === r && values.stage === 4) throw new Error("Stage change failed");
          return update.set(values as typeof r.$inferInsert);
        } };
      };
    } });
    return body({ ...tx, q });
  }) };
  await refused(failing, "Stage change failed");
  const version = (await readProductPrivacy(s, id)).version;
  await saveProductPrivacy(s, directory, pm.personId, { ...target, version, answer: "unsure" });
  const before = await counts(s);
  const first = await freeze();
  expect(await counts(s)).toEqual({ stage: 4, snapshots: 1, documents: 1, events: before.events + 1 });
  const [doc] = await s.q.select().from(item).where(eq(item.id, first.doc_item_id));
  expect(doc).toMatchObject({ title: "Package " + id + " S-1", project_id: trackerId("test") });
  expect(doc!.body).toContain("S1 v1 Dispatch");
  const saved = await showSnapshot(s, first.id);
  expect(JSON.stringify(saved.items)).not.toContain("product_privacy");
  expect(JSON.stringify(saved.items)).not.toContain('"answer":"unsure"');
  expect(saved.items.filter(i => i.source === "record")).toHaveLength(9);
  expect(saved.items.find(i => i.key === "evidence")!.content).toMatchObject({
    rows: expect.arrayContaining([expect.objectContaining({ inputs: [{ store: "question", key: "Q1", revision: 1 }] })]),
  });
  expect((await listSnapshots(s, id))[0]!.item_count).toBe(18);
  expect((await compareSnapshot(s, first.id)).every(row => row.status === "same")).toBe(true);
  const staff = (rows: typeof saved.items) => snapshotChecks(rows).find(c => c.id === "check-8")!.state;
  expect(staff(saved.items.filter(i => i.source !== "check"))).toBe("not_recorded");
  expect(staff(saved.items.filter(i => i.key !== "SR-4"))).toBe("not_recorded");
  expect(staff(saved.items.map(i => i.key === "SR-1" ? { ...i, content: { revision: 1, fact: { used: "no" } } } : i))).toBe("not_recorded");
  await isolated(s, async tx => {
    await tx.q.update(snapshotItem).set({ content: "{" }).where(eq(snapshotItem.key, "SR-4"));
    expect((await scopedGateView(tx, id)).checks.find(c => c.id === "check-8")!.state).toBe("not_recorded");
  });
  await isolated(s, async tx => {
    await tx.q.delete(tx.t.staffRecord);
    await tx.q.delete(a);
    const gate = await scopedGateView(tx, id);
    expect(gate.checks.map(c => c.state)).toEqual(Array(13).fill("pass"));
    expect(JSON.stringify(gate)).not.toContain(viewer.email);
    await tx.q.update(r).set({ stage: 3 });
    await refused(tx, "Reload", pm, { ...input, latest: 1 });
  });
  const keyring = { active: "test", keys: new Map([["test", "fixture"]]) };
  const proof = await signedFor(s, id, keyring);
  await sign(s, { directory, keyring }, owner, { releaseId: id, workspace: "test", snapshotId: first.id,
    expectedVersion: proof.version!, decision: "plan_signed" });
  expect((await signedFor(s, id, keyring)).packageSignedFor).toBe(first.id);
  const bytes = () => s.q.select().from(snapshotItem).where(eq(snapshotItem.snapshot_id, first.id))
    .orderBy(snapshotItem.source, snapshotItem.key);
  const original = await bytes();
  await refusePlan(s, { directory }, owner, { releaseId: id, snapshotId: first.id, reason: "Clarify timing" });
  await isolated(s, tx => scopedReads(tx, target.initiative, other.key, pm.personId, first.id));
  await refused(s, "Reload");
  await edit();
  await refused(s, "Evidence", pm, { ...input, latest: 1 });
  await measures(2, "New register");
  await pack("C-1", claim, "Count each order");
  await confirm();
  await appointGrant(s, directory, pm.email, { ...grant, decisions: ["freeze"] as const });
  expect((await freeze(s, viewer, { ...input, latest: 1 })).n).toBe(2);
  expect(await bytes()).toEqual(original);
  expect(await showSnapshot(s, first.id)).toEqual(saved);
  expect((await signedFor(s, id, keyring)).packageSignedFor).toBeUndefined();
}

export async function freezeRaces(s: Store) {
  const { id, target, pm, confirm, architect, io, viewer } = await freezeFixture(s, "live");
  await confirm();
  const freeze = () => freezeRelease(s, directory, pm.personId, { ...target, latest: 0 });
  const p = s.t.popiaItem;
  await s.q.update(p).set({ decision: null }).where(eq(p.pop_id, "POP-1"));
  const [decision, attempt] = await Promise.allSettled([
    reviewPopia(s, directory, io, { ...target, revision: 0,
      action: { type: "sign", id: "POP-1", revision: 1, decision: "not_applicable" } }),
    freeze(),
  ]);
  expect(decision.status).toBe("fulfilled");
  if (attempt.status === "fulfilled") {
    const snapshot = await showSnapshot(s, attempt.value.id);
    expect(snapshot.items.find(i => i.key === "POP-1")).toMatchObject({ revision: 2, content: { decision: "not_applicable" } });
    await refusePlan(s, { directory }, io, { releaseId: id, snapshotId: snapshot.id, reason: "Review costs" });
  } else {
    expect(attempt.reason.message).toContain("POPIA");
    expect(await listSnapshots(s, id)).toHaveLength(0);
  }
  const latest = attempt.status === "fulfilled" ? 1 : 0;
  // The fallback-owner lookup runs after planList, while freeze is evaluating checks.
  // A second connection must not be able to update the question at this point.
  let locked = false;
  const probing = { employment: async (email: string) => {
    if (email === viewer.email) {
      const d = s.t.planningDetail;
      const row = s.q.select().from(d).where(eq(d.key, "Q1"));
      try {
        await (row as unknown as { for(mode: "update", options: { noWait: true }): Promise<unknown> })
          .for("update", { noWait: true });
      } catch (error) {
        const pg = error instanceof Error ? error.cause ?? error : error;
        if ((pg as { errno?: string }).errno !== "55P03") throw error;
        locked = true;
      }
      return "suspended" as const;
    }
    return "active" as const;
  } };
  await expect(freezeRelease(s, probing, pm.personId, { ...target, latest })).rejects.toThrow("Fallback");
  expect(locked).toBe(true);
  const send = () => freezeRelease(s, directory, pm.personId, { ...target, latest });
  const [cost, ...results] = await Promise.allSettled([
    saveScopingCost(s, directory, architect.personId, { ...target, expected: 1, estimate: "Three days" }),
    send(), send(),
  ]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const all = await listSnapshots(s, id);
  expect(all).toHaveLength(latest + 1);
  const saved = await showSnapshot(s, all[0]!.id);
  expect(saved.items.find(i => i.key === "POP-1")).toMatchObject({ revision: 2, content: { decision: "not_applicable" } });
  if (cost.status === "rejected") expect(cost.reason.message).toContain("unfrozen");
  expect(saved.items.find(i => i.source === "record" && i.key === "cost")!.content.estimate)
    .toBe(cost.status === "fulfilled" ? "Three days" : "Two days");
}
