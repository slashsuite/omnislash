/// <reference lib="dom.asynciterable" />
import { scopingResponse } from "../src/server/jasper/scoping.ts";
import { setConfig } from "../../cli/src/config.ts";
import { saveProductPrivacy } from "../../cli/src/scoping-privacy.ts";
import { POPIA } from "../../cli/src/popia.ts";
import { jasperChecks, jasperFacts } from "../../cli/src/release-facts.ts";
import { emptyScoping } from "../../cli/test/scoping-plan-story.ts";
import { saveScoping } from "../../cli/src/scoping-save-planning.ts";
import { scopingWrite } from "../src/server/jasper/scoping-write.ts";
import { expect, test } from "bun:test";
import { planAdd, planRead, planSet } from "../../cli/src/commands/plan.ts";
import { eq, inArray } from "../../cli/src/db/orm.ts";
import { scopedGateView } from "../../cli/src/scoped-gate.ts";
import { packStory } from "../../cli/test/pack-v2-story.ts";
import { leaseRealPgDb } from "../../cli/test/pg/real-schema.ts";
import { openStore, sqliteStoreFor, type Store } from "../../cli/src/db/store.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { freshDb, spawnBudget } from "../../cli/test/helpers.ts";
import { loadScoping, NOT_RECORDED, scopingFor } from "../src/server/jasper/scoping-facts.ts";

const order = [...Array.from({ length: 10 }, (_, n) => "check-" + (n + 1)), "overlap", "recheck", "cost"];

async function fixture() {
  const s = sqliteStoreFor(freshDb());
  await preparePackage(s);
  return s;
}

test("the scoping view shows the release, its records and every freeze check", async () => {
  const s = await fixture();
  const view = (await loadScoping(s, "PRJ-14", "R1"))!;
  expect(view.header).toMatchObject({ initiative: "PRJ-14", release: "R1", stage: 3, stageName: "Scoping", state: "active" });
  expect(view.scopeCounts).toEqual({ total: 7, in: 0, out: 0 });
  expect(view.scope).toHaveLength(7);
  expect(view.requirements).toHaveLength(9);
  expect(view.criteria).toHaveLength(13);
  expect(view.checks.map((c) => c.id)).toEqual(order);
  const byId = Object.fromEntries(view.checks.map((c) => [c.id, c]));
  for (const id of ["check-7", "check-8", "check-10", "recheck"]) {
    expect(byId[id]!.pass).toBe(false);
    expect(byId[id]!.gaps).toContain(NOT_RECORDED);
  }
  for (const id of ["check-5", "check-9", "overlap", "cost"]) expect(byId[id]!.pass).toBe(false);
  // Every criterion covers F1, so F2 to F9 have no test and coverage is a draft.
  expect(view.coverage).toBe("draft");
  expect(byId["check-4"]!.gaps).toContain("F2 has no test");
});

test("a scope item with neither In nor Out is named by the scope check", async () => {
  const s = await fixture();
  const view = (await loadScoping(s, "PRJ-14", "R1"))!;
  expect(view.checks.find((c) => c.id === "check-2")!.gaps).toContain("S1 needs In or Out");
  const s1 = await planRead(s, "PRJ-14:S1");
  await planSet(s, s1.id, { expect: s1.revision, scope_state: "in" });
  const after = (await loadScoping(s, "PRJ-14", "R1"))!;
  expect(after.checks.find((c) => c.id === "check-2")!.gaps).not.toContain("S1 needs In or Out");
  expect(after.scopeCounts).toMatchObject({ in: 1, out: 0 });
});

test("the POPIA summary carries the decision state and no evidence or reason text", async () => {
  const s = await fixture();
  const { popiaItem: p } = s.t;
  await s.q.update(p).set({ evidence: '["secret evidence"]', reason: "secret reason", exception_evidence: '["secret exception"]' });
  const view = (await loadScoping(s, "PRJ-14", "R1"))!;
  expect(view.popia.length).toBeGreaterThan(0);
  for (const x of view.popia) expect(Object.keys(x).sort()).toEqual(["decision", "discovery", "key"]);
  expect(JSON.stringify(view)).not.toMatch(/secret/);
});

test("an unknown release is null, and nobody signed in gets no release data", async () => {
  const s = await fixture();
  expect(await loadScoping(s, "PRJ-14", "R9")).toBeNull();
  expect(await loadScoping(s, "PRJ-99", "R1")).toBeNull();
  expect(await scopingFor(s, null, "PRJ-14", "R1")).toEqual({ signedIn: false });
  const signed = await scopingFor(s, { personId: 1 }, "PRJ-14", "R1");
  expect(signed.signedIn && signed.view?.header.initiative).toBe("PRJ-14");
});

test("Scoping saves refresh counts and coverage and keep sensitive input out of replies", async () => {
  const s = sqliteStoreFor(freshDb());
  const { personId, directory } = await preparePackage(s);
  await s.q.delete(s.t.packageSnapshot);
  const session = { person: { personId, staff: true }, smoke: false };
  const data = { initiative: "PRJ-14", release: "R1", workspace: "live" as const };
  const risk = { ...data, kind: "risk", fields: { title: "1234567890" } };
  expect(await scopingWrite(s, directory, { ...session, smoke: true }, risk)).toHaveProperty("error");
  expect(await s.q.select().from(s.t.heldInput)).toHaveLength(0);
  expect(await scopingWrite(s, directory, session, { ...risk, fields: { title: "4111 1111 1111 1111" } }))
    .toEqual({ error: expect.stringContaining("payment card. Remove") });
  expect((await scopingWrite(s, directory, session, { ...risk, fields: { title: "Review", owner: "   " } })).stale).toBeUndefined();
  const reply = await scopingWrite(s, directory, session, risk);
  expect(JSON.stringify(reply)).not.toContain("1234567890");
  expect(reply.error).toMatch(/held/);
  const scope = await planRead(s, "PRJ-14:S1");
  expect(await scopingWrite(s, directory, session, { ...data, kind: "scope", id: scope.id, expect: 1, fields: { scope_state: "in" } })).toEqual({});
  for (let n = 1; n <= 9; n++) {
    const req = await planRead(s, "PRJ-14:F" + n);
    expect(await scopingWrite(s, directory, session, { ...data, kind: "requirement", id: req.id, expect: 1, fields: { scope: "S1", owner: "PM", step: "1" } })).toEqual({});
  }
  for (let n = 2; n <= 9; n++) {
    expect(await scopingWrite(s, directory, session, { ...data, kind: "criterion", fields: { title: "Verify", covers: "F" + n } })).toEqual({});
  }
  const refreshed = await loadScoping(s, "PRJ-14", "R1");
  expect(refreshed?.scopeCounts.in).toBe(1);
  expect(refreshed?.coverage).toBe("complete");
});

const otherFieldsError = "Check the title, owner and due date, then save again.";

const invalidPlanningCases: { kind: string; fields: Record<string, string>; error: string }[] = [
  { kind: "scope", fields: { scope_state: "SYNTHETIC_SCOPE_STATUS" }, error: "Check the title and status, then save again." },
  { kind: "requirement", fields: { priority: "SYNTHETIC_REQUIREMENT_PRIORITY" }, error: "Check the title, owner, due date, priority, scope item and step, then save again." },
  { kind: "criterion", fields: { covers: "F1", due: "SYNTHETIC_CRITERION_DUE" }, error: "Check the title, owner, due date and requirement, then save again." },
  { kind: "question", fields: { due: "SYNTHETIC_QUESTION_DUE" }, error: "Check the title, owner, due date and linked test, then save again." },
  { kind: "risk", fields: { due: "SYNTHETIC_RISK_DUE" }, error: otherFieldsError },
  { kind: "action", fields: { due: "SYNTHETIC_ACTION_DUE" }, error: otherFieldsError },
  { kind: "decision", fields: { due: "SYNTHETIC_DECISION_DUE" }, error: otherFieldsError },
  { kind: "signoff", fields: { due: "SYNTHETIC_SIGNOFF_DUE" }, error: otherFieldsError },
  { kind: "SYNTHETIC_UNKNOWN_KIND", fields: {}, error: otherFieldsError },
];

test.each(invalidPlanningCases)("Scoping gives safe field guidance when saving $kind fails validation", async ({ kind, fields, error }) => {
  const db = freshDb();
  try {
    const s = sqliteStoreFor(db);
    const { personId, directory } = await preparePackage(s);
    await s.q.delete(s.t.packageSnapshot);
    const session = { person: { personId, staff: true }, smoke: false };
    const reply = await scopingWrite(s, directory, session, {
      initiative: "PRJ-14", release: "R1", workspace: "live", kind,
      fields: { title: "SYNTHETIC_TITLE", ...fields },
    });
    expect(reply).toEqual({ error });
    expect(JSON.stringify(reply)).not.toContain("SYNTHETIC_");
  } finally {
    db.close();
  }
});

test("Scoping needs independent IO approval for both non-use declarations", async () => {
  const s = await fixture();
  const check = async () => (await loadScoping(s, "PRJ-14", "R1"))!.checks.find(c => c.id === "check-8")!;
  const t = s.t.staffRecord;
  const evidence = JSON.stringify({ applicability: "unused", dates: {}, approvedOn: "2026-01-01" });
  await s.q.insert(t).values({ release_id: "PRJ-14/R1", rule: "SR-1", revision: 2, evidence });
  expect((await check()).pass).toBe(false);
  await s.q.insert(t).values({ release_id: "PRJ-14/R1", rule: "SR-4", revision: 2, evidence });
  expect((await check()).pass).toBe(true);
  await s.q.update(t).set({ revision: 3, evidence: JSON.stringify({ applicability: "unused", dates: {} }) });
  expect((await check()).pass).toBe(false);
});

test("Scoping screens answers and clears only the answered question's blocking gap", async () => {
  const s = sqliteStoreFor(freshDb());
  const { personId, directory } = await preparePackage(s);
  await s.q.delete(s.t.packageSnapshot);
  const session = { person: { personId, staff: true }, smoke: false };
  const target = { initiative: "PRJ-14", release: "R1" };
  const plan = { ...target, project: "intake" };
  const q = await planAdd(s, { ...plan, kind: "question", title: "When?", due: "2001-01-01", blocking: true });
  const details = { owner: "Dispatch", due: "2027-01-12" };
  await planAdd(s, { ...plan, kind: "decision", title: "Use local time", ...details });
  const condition = await planAdd(s, { ...plan, kind: "signoff", title: "Verify time", ...details });
  const read = async () => (await loadScoping(s, target.initiative, target.release))!;
  const answer = (resolution: string, expect = 1) => scopingWrite(s, directory, session,
    { ...target, workspace: "live", kind: "question", id: q.id, expect, fields: {}, resolution });
  const card = "4111 1111 1111 1111";
  const reply = await answer(card);
  expect(reply.error).toContain("payment card");
  expect(JSON.stringify(reply)).not.toContain(card);
  expect(await answer(" ")).toEqual({ error: "Write an answer, then try again." });
  const before = await read();
  expect(before.questions[0]?.overdue).toBe(true);
  expect(before.questions[0]).not.toHaveProperty("answer");
  expect(before.checks[0]!.gaps).toContain(q.key + " is blocking");
  expect(await answer("At noon")).toEqual({});
  expect(await answer("Later", 2)).toEqual({ error: "This record changed. Reload Scoping before editing again.", stale: true });
  const after = await read();
  expect(after.questions[0]).not.toHaveProperty("overdue");
  expect(after.questions).toMatchObject([{ open: false, answer: "At noon" }]);
  expect(after.checks[0]!.gaps).not.toContain(q.key + " is blocking");
  expect(after.decisions).toEqual([{ key: "D1", open: true, title: "Use local time", ...details }]);
  expect(after.signoffs).toEqual([{ key: "SO1", open: true, title: "Verify time", ...details }]);
  await s.q.update(s.t.item).set({ status: "closed" }).where(eq(s.t.item.id, condition.id));
  await s.q.update(s.t.planningDetail).set({ resolution: "Verified" }).where(eq(s.t.planningDetail.item_id, condition.id));
  expect((await read()).signoffs).toMatchObject([{ open: false, outcome: "Verified" }]);
});

async function livePack(s: Store) {
  const read = async () => (await loadScoping(s, "PRJ-14", "R1"))!;
  let passed = false;
  await packStory(s, async (check) => {
    const view = await read();
    expect(view.checks.map(c => c.id)).toEqual(order);
    expect(view.checks[9]).toMatchObject({ pass: false, gaps: [NOT_RECORDED] });
    expect(JSON.stringify(view)).not.toMatch(/Notify applicants|Dispatch lead|Consent|officer@example/);
    if (check.gaps.includes("Pack needs plan claims")) {
      expect(view.checks[6]).toEqual({ ...check, gaps: [NOT_RECORDED, "Pack needs plan claims", "Pack needs purposes"] });
      return;
    }
    expect(view.checks[6]).toEqual(check);
    if (!check.pass || passed) return;
    passed = true;
    const frozen = await scopedGateView(s, "PRJ-14/R1");
    expect(frozen.checks[6]).toMatchObject({ id: "check-7", state: "not_recorded" });

    const t = s.t.packRevision;
    const ids: string[] = [];
    try {
      for (const release of ["R2", "R1"]) {
        const id = crypto.randomUUID();
        await s.q.insert(t).values({
          id, release_id: "PRJ-14/" + release, key: "C-1", revision: 99,
          record: "{private payload", author: "PM", at: new Date().toISOString(),
        });
        ids.push(id);
        const latest = await read();
        expect(JSON.stringify(latest)).not.toContain("private payload");
        if (release === "R2") expect(latest.checks).toEqual(view.checks);
        else expect(latest.checks).toEqual(view.checks.map(c =>
          c.id === "check-7" ? { ...check, pass: false, gaps: [NOT_RECORDED] } : c));
      }
    } finally {
      await s.q.delete(t).where(inArray(t.id, ids));
    }
  });
  expect(passed).toBe(true);
}

test("Scoping follows current pack reviews on SQLite", async () => {
  const db = freshDb();
  try {
    await livePack(sqliteStoreFor(db));
  } finally {
    db.close();
  }
});

test("Scoping follows current pack reviews on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try {
    await livePack(store);
  } finally {
    await store.close?.();
  }
}, spawnBudget(3));

test("requirement status is editable without changing readiness, coverage or scope counts", async () => {
  const s = sqliteStoreFor(freshDb());
  const { personId, directory } = await preparePackage(s);
  await s.q.delete(s.t.packageSnapshot);
  const session = { person: { personId, staff: true }, smoke: false };
  const data = { initiative: "PRJ-14", release: "R1", workspace: "live" as const };
  const load = async () => (await loadScoping(s, data.initiative, data.release))!;
  const { checks, coverage, scopeCounts } = await load();
  for (const scope_state of ["proposed", "to_confirm", "confirmed", ""] as const) {
    const req = await planRead(s, data.initiative + ":F1");
    expect(await scopingWrite(s, directory, session, {
      ...data, kind: "requirement", id: req.id, expect: req.revision, fields: { scope_state },
    })).toEqual({});
    const current = await load();
    expect(current.requirements.find(x => x.key === "F1")?.state).toBe(scope_state || undefined);
    expect((await planRead(s, req.id)).scope_state).toBe(scope_state || null);
    expect(current.checks).toEqual(checks);
    expect(current.coverage).toEqual(coverage);
    expect(current.scopeCounts).toEqual(scopeCounts);
  }
});

async function actionStory(s: Store) {
  const { personId, ownerId, directory, freeze } = await preparePackage(s);
  await s.q.delete(s.t.packageSnapshot);
  const session = { person: { personId, staff: true }, smoke: false };
  const target = { initiative: "PRJ-14", release: "R1", workspace: "live" as const, kind: "action" };
  const read = async () => (await loadScoping(s, target.initiative, target.release))!;
  const { checks, coverage, scopeCounts } = await read();
  const add = { ...target, fields: { title: "Send instructions", owner: "Dispatch", due: "2001-01-01" } };
  expect((await scopingWrite(s, directory, { ...session, person: { personId: ownerId, staff: true } }, add)).error).toBeTruthy();
  expect(await scopingWrite(s, directory, session, add)).toEqual({});
  const current = await read();
  expect(current.actions).toEqual([{ ...add.fields, key: "A1", open: true, blocking: false, overdue: true }]);
  expect(current.checks).toEqual(checks);
  expect(current.coverage).toEqual(coverage);
  expect(current.scopeCounts).toEqual(scopeCounts);
  const { id } = await planRead(s, target.initiative + ":A1");
  const move = { ...target, id, expect: 1, open: false, fields: {} };
  expect(await scopingWrite(s, directory, session, { ...target, id, expect: 1, fields: { owner: "Support" } })).toEqual({});
  expect((await scopingWrite(s, directory, session, move)).stale).toBe(true);
  const close = { ...move, expect: 2 };
  for (const invalid of [{ ...close, fields: { title: "Replace" } }, { ...close, resolution: "Done" },
    { ...close, kind: "question" }, { ...add, open: true }])
    expect((await scopingWrite(s, directory, session, invalid)).error).toContain("Check the title");
  expect(await scopingWrite(s, directory, session, close)).toEqual({});
  const closed = (await read()).actions[0];
  expect(closed).toMatchObject({ owner: "Support", open: false });
  expect(closed).not.toHaveProperty("overdue");
  expect((await scopingWrite(s, directory, session, { ...close, expect: 3 })).stale).toBe(true);
  expect(await scopingWrite(s, directory, session, { ...close, expect: 3, open: true })).toEqual({});
  expect((await read()).actions[0]?.overdue).toBe(true);
  await freeze();
  expect((await scopingWrite(s, directory, session, { ...close, expect: 4 })).error).toContain("unfrozen");
}

test("the assigned PM tracks actions independently of readiness on SQLite", async () => {
  const db = freshDb();
  try { await actionStory(sqliteStoreFor(db)); } finally { db.close(); }
});

test("the assigned PM tracks actions independently of readiness on Postgres", async () => {
  const lease = await leaseRealPgDb();
  const store = await openStore({ kind: "postgres", connection: lease.options as unknown as Record<string, unknown> });
  try { await actionStory(store); } finally { await store.close?.(); }
}, spawnBudget(3));

test("reading a new release creates nothing and reopened blocking records restore their gaps", async () => {
  const s = sqliteStoreFor(freshDb());
  const { directory, personId } = await preparePackage(s);
  const target = await emptyScoping(s, directory, "test");
  const read = async () => (await loadScoping(s, target.initiative, target.release, personId, () => directory, directory))!;
  const save = (kind: string, fields: Record<string, string | boolean>, change = {}) =>
    saveScoping(s, directory, personId, { ...target, kind, fields, ...change });
  const { checks, coverage, scopeCounts, productPrivacy } = await read();
  const id = target.initiative + "/" + target.release;
  expect(await s.q.select().from(s.t.releaseIntake).where(eq(s.t.releaseIntake.release_id, id))).toEqual([]);
  expect(productPrivacy).toMatchObject({ answer: null, revision: 0, canEdit: true });
  await saveProductPrivacy(s, directory, personId, { ...target, version: productPrivacy!.version, answer: "yes" });
  const answered = await read();
  expect(answered).toMatchObject({ checks, coverage, scopeCounts, requirements: [], productPrivacy: { answer: "yes" } });
  await setConfig(s, "jasper_signin_domain", "example.test");
  const response = (smoke: boolean) => scopingResponse(s, { person: { personId, staff: true }, smoke }, target);
  expect(await response(false)).toMatchObject({ signedIn: true, view: { productPrivacy: answered.productPrivacy } });
  const summary = await response(true);
  expect(summary).toMatchObject({ signedIn: true, view: { requirements: [] } });
  expect(JSON.stringify(summary)).not.toContain("productPrivacy");
  expect(JSON.stringify(summary)).not.toContain(answered.productPrivacy!.version);
  expect(await s.q.select().from(s.t.project).where(eq(s.t.project.id, "jasper-test"))).toHaveLength(0);
  for (const kind of ["decision", "signoff"]) await save(kind, { title: kind });
  expect(await read()).toMatchObject({ checks, coverage, scopeCounts });
  for (const kind of ["risk", "question"]) {
    const { id, key } = await save(kind, { title: kind, blocking: true });
    const gap = key + " is blocking";
    expect((await read()).checks[0]!.gaps).toContain(gap);
    await save(kind, {}, { id, expect: 1, resolution: "Verified" });
    const closed = await read();
    expect(closed.checks[0]!.gaps).not.toContain(gap);
    const register = kind === "risk" ? "risks" : "questions";
    expect(closed[register][0]?.answer).toBe("Verified");
    await save(kind, {}, { id, expect: 2, open: true });
    const reopened = await read();
    expect(reopened.checks[0]!.gaps).toContain(gap);
    expect(reopened[register][0]).not.toHaveProperty("answer");
  }
});

test("empty inputs keep only the optional questions and risks check passing among the register checks", () => {
  const facts = jasperFacts({ questions: [], risks: [], scope: [], requirements: [], criteria: [], popia: [] });
  const checks = jasperChecks(facts);
  expect(checks[0]).toMatchObject({ pass: true, gaps: [] });
  for (const [id, gap] of [["check-2", "No scope items"], ["check-3", "No requirements"],
    ["check-4", "No requirements"], ["check-6", "0 of 14 POPIA items recorded"]])
    expect(checks.find(c => c.id === id)).toMatchObject({ pass: false, gaps: [gap, NOT_RECORDED] });

  facts.scope.push({ key: "S1", scopeState: "out" });
  facts.requirements.push({ key: "F1", priority: "could" });
  expect(jasperChecks(facts).slice(1, 4).map(c => c.pass)).toEqual([true, true, true]);
  const items = Object.keys(POPIA).map(key => ({ key, discovery: false, ioDecision: "cleared" as const }));
  const popiaCheck = (popia: typeof facts.popia) => jasperChecks({ ...facts, popia })[5];
  expect(popiaCheck(items)).toMatchObject({ pass: true, gaps: [] });
  const partial = items.slice(0, 13);
  const unknown = { ...items[0]!, key: "unknown" };
  for (const rows of [partial, [...partial, items[0]!], [...partial, unknown]])
    expect(popiaCheck(rows)).toMatchObject({ pass: false, gaps: ["13 of 14 POPIA items recorded", NOT_RECORDED] });
  for (const extra of [items[0]!, unknown])
    expect(popiaCheck([...items, extra])).toMatchObject({ pass: false, gaps: ["Remove duplicate or unknown POPIA items.", NOT_RECORDED] });
  expect(popiaCheck([{ key: "POP-1", discovery: false }])?.gaps).toEqual([
    "POP-1 needs IO clearance or a signed exemption", "1 of 14 POPIA items recorded", NOT_RECORDED,
  ]);
});
