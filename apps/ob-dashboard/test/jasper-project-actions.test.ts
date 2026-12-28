import { eq } from "../../cli/src/db/orm.ts";
import { processAction, processNext } from "../src/lib/process-next.ts";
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
      "PRJ-1/R1": { role: "Requester", text: "Complete the missing request." },
      "PRJ-16/R1": { role: "PM", text: "Add a scope item, then choose In or Out." },
    });
    const missing = await projectActions(store, { person: { ...person, personId: -1 }, smoke }, request);
    expect(missing).toEqual({ "PRJ-16/R1": actions["PRJ-16/R1"]! });
  }
});

test("passing every check leaves a stage-specific review action", () => {
  const checks = [{ id: "overlap", label: "Overlap", pass: true, gaps: [] }];
  expect(firstAction("intake", checks)).toEqual({ role: "Sponsor", text: "Review intake" });
  expect(firstAction("intake", checks, { noSponsor: true })).toEqual({ role: "PM", text: "Review intake" });
  expect(firstAction("scoping", checks)).toEqual({ role: "PM", text: "Review readiness" });
});

test("only staff with access to Current process see its next action", async () => {
  const { store, person } = await world();
  const request = { ...query, ids: ["PRJ-19/R1"] };
  expect(await projectActions(store, { person, smoke: false }, request)).toEqual({
    "PRJ-19/R1": { role: "PM", text: "Complete the evidence." },
  });
  expect(await projectActions(store, { person, smoke: true }, request)).toEqual({});
  expect(await projectActions(store, { person: { ...person, personId: -1 }, smoke: false }, request)).toEqual({});
});

test("holds precede corrections, validation and baseline actions", () => {
  const record = { hold: false, corrections: [] as string[], process: false, data: false };
  const action = (facts: Partial<typeof record>) =>
    processAction(processNext({ ...record, ...facts }, { next: "PM and information officer to agree" }));
  expect(action({ hold: true, corrections: ["Missing"] })).toEqual({ role: "IO", text: "Ask an administrator about the hold." });
  expect(action({ corrections: ["Missing"] })?.role).toBe("PM");
  expect(action({})?.role).toBe("Process owner and data owner");
  expect(action({ data: true })?.role).toBe("Process owner");
  expect(action({ process: true })?.role).toBe("Data owner");
  expect(action({ process: true, data: true })).toEqual({ role: "PM and IO", text: "Agree." });
  expect(processAction("No public holiday calendar for 2028")).toBeNull();
});

test("names one verified holder and keeps only the role for smoke or unsafe names", async () => {
  const { store, person } = await world();
  const { staffRole, initiative, signinPerson } = store.t;
  const email = "staff@example.test";
  await store.q.insert(staffRole).values({ role: "pm", email, set_by: "admin", set_at: new Date().toISOString() });
  await store.q.insert(store.t.projectRole).values({ initiative_key: "PRJ-16", role: "pm", email,
    assigned_by: "admin", assigned_at: new Date().toISOString() });
  const id = "PRJ-16/R1";
  const action = async (smoke = false) => (await projectActions(store, { person, smoke }, { ...query, ids: [id] }))[id];
  const role = { role: "PM", text: "Add a scope item, then choose In or Out." };
  expect(await action()).toEqual({ ...role, name: "Private Staff" });
  expect(await action(true)).toEqual(role);
  await store.q.update(signinPerson).set({ name: email }).where(eq(signinPerson.id, person.personId));
  expect(await action()).toEqual(role);
  await store.q.update(signinPerson).set({ name: "Private Staff" }).where(eq(signinPerson.id, person.personId));
  await store.q.update(initiative).set({ smoke_run_id: "practice" }).where(eq(initiative.key, "PRJ-16"));
  expect(await action()).toEqual(role);
});
