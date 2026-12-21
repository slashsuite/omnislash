import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { seedRegister } from "../../cli/test/release-story.ts";
import { firstAction, projectActions, validateActions } from "../src/server/jasper/project-actions.server.ts";

const query = { workspace: "live", ids: ["PRJ-1/R1", "PRJ-16/R1"] } as const;
async function world() {
  const store = sqliteStoreFor(freshDb());
  await seedRegister(store);
  await setConfig(store, "jasper_signin_domain", "example.test");
  const personId = await createSigninSession(store, {
    google_sub: "staff", email: "staff@example.test", name: "Private Staff", hd: "example.test",
  }, "session");
  return { store, person: { staff: true, personId } };
}

test("refuses malformed, duplicate and oversized action batches", () => {
  for (const ids of [[], ["PRJ-1"], ["PRJ-1/R0"], ["PRJ-1/R1/"], ["PRJ-1/R1", "PRJ-1/R1"],
    Array.from({ length: 11 }, (_, i) => `TEST-${i + 1}/R1`)]) {
    expect(() => validateActions({ workspace: "live", ids })).toThrow();
  }
  expect(() => validateActions({ workspace: "other" as "live", ids: ["PRJ-1/R1"] })).toThrow();
});

test("denies nonstaff and rejects a whole batch crossing workspace or active boundaries", async () => {
  const { store, person } = await world();
  const request = { ...query, ids: [...query.ids] };
  const session = { person, smoke: false };
  expect(await projectActions(store, null, request)).toEqual({});
  expect(await projectActions(store, { ...session, person: { ...person, staff: false } }, request)).toEqual({});
  expect(await projectActions(store, session, { ...request, workspace: "test" })).toEqual({});
  expect(await projectActions(store, session, { ...request, ids: [...query.ids, "PRJ-6/R1"] })).toEqual({});
});

test("returns only the first unmet role and action even in smoke, isolating unavailable intake", async () => {
  const { store, person } = await world();
  const request = { ...query, ids: [...query.ids] };
  for (const smoke of [true, false]) {
    const actions = await projectActions(store, { person, smoke }, request);
    expect(actions).toEqual({
      "PRJ-1/R1": { role: "CEO", text: "Assign a sponsor." },
      "PRJ-16/R1": { role: "PM", text: "Define the measures and their units." },
    });
    const missing = await projectActions(store, { person: { ...person, personId: -1 }, smoke }, request);
    expect(missing).toEqual({ "PRJ-16/R1": actions["PRJ-16/R1"]! });
  }
});

test("passing every check leaves a stage-specific review action", () => {
  const checks = [{ id: "overlap", label: "Overlap", pass: true, gaps: [] }];
  expect(firstAction("intake", checks)).toEqual({ role: "Sponsor", text: "Review intake" });
  expect(firstAction("scoping", checks)).toEqual({ role: "PM", text: "Review readiness" });
});
