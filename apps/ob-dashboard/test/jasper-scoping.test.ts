import { expect, test } from "bun:test";
import { planRead, planSet } from "../../cli/src/commands/plan.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { freezeChecks } from "../../../platform/state-machine/src/release-checks.ts";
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
  const order = freezeChecks({ steps: [], scope: [], requirements: [], criteria: [], questions: [], risks: [], sources: [], popia: [], claims: [], purposes: [], conditions: [], evidence: [], sr1: { used: false }, sr4: { used: false } } as never).map((c) => c.id);
  expect(view.checks.map((c) => c.id)).toEqual(order);
  expect(order).toHaveLength(13);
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
