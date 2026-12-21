import { scopingWrite } from "../src/server/jasper/scoping-write.ts";
import { expect, test } from "bun:test";
import { planRead, planSet } from "../../cli/src/commands/plan.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { loadScoping, NOT_RECORDED, scopingFor } from "../src/server/jasper/scoping-facts.ts";

async function fixture() {
  const s = sqliteStoreFor(freshDb());
  await preparePackage(s);
  return s;
}

test("the scoping view shows the release, its records and every freeze check", async () => {
  const s = await fixture();
  const view = (await loadScoping(s, "PRJ-14", "R1"))!;
  expect(view.header).toMatchObject({ initiative: "PRJ-14", release: "R1", stage: 3, stageName: "Scoping", state: "active" });
  expect(view.scopeCounts.total).toBe(7);
  expect(view.scope).toHaveLength(7);
  expect(view.requirements).toHaveLength(9);
  expect(view.criteria).toHaveLength(13);
  const order = [...Array.from({ length: 10 }, (_, n) => "check-" + (n + 1)), "overlap", "recheck", "cost"];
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
