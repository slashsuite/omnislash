import { freshPgStore } from "../../cli/test/pg/store.ts";
import { expect, spyOn, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { seedRegister } from "../../cli/test/release-story.ts";
import { createInitiative, openRelease } from "../../cli/src/releases.ts";
import * as scoping from "../src/server/jasper/scoping-facts.ts";
import { myWork } from "../src/server/jasper/my-work.server.ts";

const email = "staff@example.test";
const company = { email, role: "pm", set_by: email, set_at: "2026-01-01" };
async function world() {
  const db = freshDb();
  const store = sqliteStoreFor(db);
  await seedRegister(store);
  await setConfig(store, "jasper_signin_domain", "example.test");
  const personId = await createSigninSession(store, {
    google_sub: "staff", email, name: "Private Staff", hd: "example.test",
  }, "session");
  const session = { person: { staff: true, personId }, smoke: false };
  const assign = (initiative_key: string, role: string, ended_at: string | null = null) =>
    store.q.insert(store.t.projectRole).values({ initiative_key, role, email, assigned_by: email, assigned_at: "2026-01-01", ended_at });
  return { store, db, session, assign, read: () => myWork(store, session, "live") };
}

test("counts distinct active releases and keeps every matching check in register order", async () => {
  const { store, session, assign, read } = await world();
  const { key } = await createInitiative(store, { workspace: "test", title: "Other", business: "Sales" });
  await openRelease(store, key, { stage: 2 });
  await assign(key, "sponsor");
  await assign("PRJ-9", "sponsor");
  await assign("PRJ-9", "business_owner");
  await assign("PRJ-6", "sponsor");
  await assign("PRJ-1", "pm");
  await assign("PRJ-16", "pm");
  await store.q.insert(store.t.staffRole).values(company);
  const work = (await read())!;
  expect(work.tasks.find(t => t.check === "budget")).toMatchObject({ role: "PM", id: "PRJ-1/R1" });
  expect(work.owned).toBe(2);
  expect(work.near).toBe(0);
  expect(work.open).toBe(work.tasks.length);
  expect(work.tasks.map(t => t.id).slice(0, 4)).toEqual(["PRJ-1/R1", "PRJ-1/R1", "PRJ-1/R1", "PRJ-16/R1"]);
  expect(new Set(work.tasks.map(t => t.id + t.check)).size).toBe(work.open!);
  expect(JSON.stringify(work)).not.toMatch(/@|Private Staff|gaps/);
  expect(await myWork(store, session, "test")).toEqual({ owned: 1, open: 0, near: 0, tasks: [] });
});

test("requires staff, current assignments and company PM authority, and skips ambiguous CEO", async () => {
  const { store, session, assign, read } = await world();
  expect(await myWork(store, null, "live")).toBeNull();
  expect(await myWork(store, { ...session, person: { ...session.person, staff: false } }, "live")).toBeNull();
  await assign("PRJ-1", "sponsor", "2026-02-01");
  await assign("PRJ-16", "pm");
  await store.q.insert(store.t.staffRole).values([{ ...company, ended_at: "2026-02-01" }, { ...company, role: "ceo" }]);
  expect((await read())!.tasks.map(t => t.role)).toEqual([]);
  await store.q.insert(store.t.staffRole).values({ ...company, role: "ceo", email: "other@example.test" });
  expect(await read()).toEqual({ owned: 0, open: 0, near: 0, tasks: [] });
});

test("denied Intake suppresses both stage totals while retaining ownership and readable Scoping", async () => {
  const { store, assign, read } = await world();
  await assign("PRJ-1", "sponsor");
  await assign("PRJ-16", "pm");
  await store.q.insert(store.t.staffRole).values(company);
  await setConfig(store, "jasper_signin_domain", "other.test");
  const work = (await read())!;
  expect(work).toMatchObject({ owned: 1, open: null, near: null });
  expect(work.tasks.length).toBeGreaterThan(1);
  expect(work.tasks.every(t => t.area === "scoping")).toBe(true);
});

test("unreadable assignments suppress every total", async () => {
  const { db, read } = await world();
  db.run("DROP TABLE project_role");
  expect(await read()).toEqual({ owned: null, open: null, near: null, tasks: [] });
});

test("near gate counts only sponsored or owned Scoping releases with zero or one failure", async () => {
  const { assign, read } = await world();
  await assign("PRJ-9", "sponsor");
  await assign("PRJ-16", "business_owner");
  await assign("PRJ-22", "sponsor");
  const original = scoping.scopingFor;
  const reader = spyOn(scoping, "scopingFor").mockImplementation(async (...args) => {
    const result = await original(...args);
    const failures = args[2] === "PRJ-16" ? 1 : args[2] === "PRJ-22" ? 2 : 0;
    if (result.signedIn && result.view) {
      result.view.checks.forEach((check, index) => { check.pass = index >= failures; });
    }
    return result;
  });
  try {
    expect(await read()).toMatchObject({ owned: 4, near: 2 });
  } finally {
    reader.mockRestore();
  }
});

for (const engine of ["sqlite", "postgres"]) test(engine + " restricts work assignments to active workspace initiatives", async () => {
  const lease = engine === "postgres" ? await freshPgStore() : null;
  const store = lease?.store ?? sqliteStoreFor(freshDb());
  try {
    const personId = await createSigninSession(store, { google_sub: "viewer", email, name: "Staff", hd: "example.test" }, "viewer");
    const session = { person: { staff: true, personId }, smoke: false };
    const roles = store.q.query.projectRole;
    const find = roles.findMany.bind(roles);
    const observed: string[] = [];
    const spy = spyOn(roles, "findMany").mockImplementation(options => {
      const query = find(options);
      const execute = query.execute.bind(query);
      query.execute = async () => {
        const rows = await execute();
        observed.push(...rows.map(row => row.initiative_key));
        return rows;
      };
      return query;
    });
    try {
      for (const workspace of ["live", "test"] as const) {
        const { key } = await createInitiative(store, { workspace, title: workspace, business: "Office" });
        await store.q.insert(store.t.projectRole).values({ initiative_key: key, role: "sponsor", email, assigned_by: email, assigned_at: company.set_at });
        if (workspace === "test") {
          expect(await myWork(store, session, workspace)).toEqual({ owned: 0, near: 0, open: 0, tasks: [] });
          expect(observed).toEqual([]);
        }
        await openRelease(store, key, { stage: 2 });
      }
      for (const workspace of ["test", "live"] as const) {
        expect(await myWork(store, session, workspace)).toEqual({ owned: 1, near: 0, open: 0, tasks: [] });
        expect(observed.splice(0)).toEqual([workspace === "test" ? "TEST-1" : "PRJ-1"]);
      }
    } finally { spy.mockRestore(); }
  } finally { await lease?.release(); }
}, 30000);
