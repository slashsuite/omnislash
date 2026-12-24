import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { sqliteStoreFor } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest, editIntake, intakeView, saveRequest } from "../src/release-intake.ts";
import { openRelease } from "../src/releases.ts";
import { freshDb } from "./helpers.ts";

const directory = { employment: async () => "active" as const };
const fields = {
  title: "Stock review", business: "Warehouse", problem: "Slow counts", whoToday: "Clerks",
  volume: "Daily", success: "Faster counts", safeExample: "Pens", timePerItem: "One minute",
};

async function fixture() {
  const db = freshDb();
  const s = sqliteStoreFor(db);
  const signIn = async (name: string) => ({ personId: await createSigninSession(s, {
    google_sub: name, name, email: name + "@example.test", hd: "example.test",
  }, name) });
  const person = await signIn("requester");
  const { key, releaseId } = await createRequest(s, directory, person, { ...fields, workspace: "test" });
  const edit = { initiative: key, release: "R1", revision: 1, fields };
  const read = async () => {
    const view = await intakeView(s, directory, person.personId, key, "R1");
    if (view.kind !== "ok") throw new Error(view.kind);
    return view;
  };
  return { db, s, person, edit, read, signIn, releaseId };
}

test("reload shows all edited fields, one new version and one audit even after a stale save", async () => {
  const { db, s, person, edit, read, releaseId } = await fixture();
  try {
    const updated = { title: "Orders", business: "Sales", problem: "Late", whoToday: "Team", volume: "Weekly",
      success: "On time", safeExample: "Paper", timePerItem: " " };
    expect(await saveRequest(s, directory, person, { ...edit, fields: updated })).toEqual({ revision: 2 });
    await expect(saveRequest(s, directory, person, edit)).rejects.toThrow("Reload");
    const view = await read();
    expect(view.initiative).toMatchObject({ title: updated.title, business: updated.business });
    expect(view.request).toMatchObject({ revision: 2, requested_by: `person:${person.personId}`, updated_by: `person:${person.personId}`,
      problem: "Late", who_today: "Team", volume: "Weekly", success: "On time", safe_example: "Paper", time_per_item: null });
    const events = await s.q.select().from(s.t.event).where(eq(s.t.event.type, "jasper.write"));
    expect(events.map(e => JSON.parse(e.payload!).target)).toEqual(["intake:new", `intake:${releaseId}`]);
  } finally { db.close(); }
});

test("invalid, foreign, inactive, smoke and mismatched requests cannot create holds", async () => {
  const { db, s, person, edit, signIn } = await fixture();
  try {
    const risky = { ...edit, fields: { ...fields, problem: "1234567890" } };
    for (const patch of [{ problem: " " }, { timePerItem: 5 }, { workspace: "live" }, { requested_by: "other" }])
      await expect(saveRequest(s, directory, person, { ...edit, fields: { ...fields, ...patch } as typeof fields })).rejects.toThrow();
    await expect(saveRequest(s, directory, await signIn("other"), risky)).rejects.toThrow("cannot edit");
    await expect(saveRequest(s, { employment: async () => "suspended" }, person, risky)).rejects.toThrow("active staff");
    await expect(saveRequest(s, directory, person, { ...risky, release: "R01" })).rejects.toThrow("cannot edit");
    const i = s.t.initiative;
    await s.q.update(i).set({ workspace: "live" });
    await expect(saveRequest(s, directory, person, risky)).rejects.toThrow("cannot edit");
    await s.q.update(i).set({ workspace: "test", smoke_run_id: crypto.randomUUID() });
    await expect(saveRequest(s, directory, person, risky)).rejects.toThrow("cannot edit");
    await s.q.update(i).set({ smoke_run_id: null });
    const smoke = await signIn("jasper-smoke");
    await s.q.update(s.t.releaseIntake).set({ requested_by: `person:${smoke.personId}` });
    await expect(saveRequest(s, directory, smoke, risky)).rejects.toThrow("cannot edit");
    expect(await s.q.select().from(s.t.heldInput)).toEqual([]);
  } finally { db.close(); }
});

test("moving stage during authorization, pausing or closing prevents the write", async () => {
  const { db, s, person, edit, read } = await fixture();
  try {
    const r = s.t.initiativeRelease;
    await expect(saveRequest(s, { async employment() {
      await s.q.update(r).set({ stage: 2 });
      return "active";
    } }, person, edit)).rejects.toThrow("active Intake");
    for (const state of ["paused", "closed"] as const) {
      await s.q.update(r).set({ stage: 1, state });
      await expect(saveRequest(s, directory, person, edit)).rejects.toThrow("active Intake");
    }
    expect((await read()).request?.revision).toBe(1);
  } finally { db.close(); }
});

test("shared initiative fields are protected and only open holds for this intake count", async () => {
  const { db, s, person, edit, read, releaseId } = await fixture();
  try {
    await openRelease(s, edit.initiative);
    for (const patch of [{ title: "Other" }, { business: "Other" }])
      await expect(saveRequest(s, directory, person, { ...edit, fields: { ...fields, ...patch } })).rejects.toThrow("shared");
    await expect(saveRequest(s, directory, person, { ...edit, fields: { ...fields, problem: "1234567890" } })).rejects.toThrow("held");
    const passed = async () => (await read()).checks.find(c => c.id === "sensitive")?.pass;
    expect(await passed()).toBe(false);
    expect((await read()).request?.revision).toBe(1);
    const h = s.t.heldInput;
    for (const target of [`intake:${releaseId}0:other`, `intake:${edit.initiative}/R2:problem`, `intake:TEST-2/R1`]) {
      await s.q.update(h).set({ target });
      expect(await passed()).toBe(true);
    }
    await s.q.update(h).set({ target: `intake:${releaseId}` });
    expect(await passed()).toBe(false);
    for (const state of ["released", "purged"] as const) {
      await s.q.update(h).set({ state, body: null });
      expect(await passed()).toBe(true);
    }
    await saveRequest(s, directory, person, { ...edit, fields: { ...fields, problem: "Corrected" } });
    expect((await read()).request?.problem).toBe("Corrected");
  } finally { db.close(); }
});

test("an intake read purges expired holds and audits expiry once", async () => {
  const { db, s, person, edit, read } = await fixture();
  try {
    const risky = { ...edit, fields: { ...fields, problem: "1234567890" } };
    await expect(saveRequest(s, directory, person, risky)).rejects.toThrow("held");
    const h = s.t.heldInput;
    await s.q.update(h).set({ expires_at: "2020-01-01T00:00:00.000Z" });
    for (let n = 0; n < 2; n++)
      expect((await read()).checks.find(c => c.id === "sensitive")?.pass).toBe(true);
    const [hold] = await s.q.select().from(h);
    expect(hold).toMatchObject({ state: "purged", body: null, decided_by: "expiry" });
    const e = s.t.event;
    const events = await s.q.select().from(e).where(eq(e.type, "held_input.expired"));
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.payload!)).toMatchObject({ id: hold!.id, target: hold!.target });
  } finally { db.close(); }
});

test("screening cannot hold a draft after the stage or revision changes during authorization", async () => {
  const { db, s, person, edit } = await fixture();
  try {
    const risky = { ...edit, fields: { ...fields, problem: "1234567890" } };
    for (const race of ["stage", "revision"]) {
      await s.q.update(s.t.initiativeRelease).set({ stage: 1 });
      await expect(saveRequest(s, { async employment() {
        if (race === "stage") await s.q.update(s.t.initiativeRelease).set({ stage: 2 });
        else await s.q.update(s.t.releaseIntake).set({ revision: 2 });
        return "active";
      } }, person, risky)).rejects.toThrow(race === "stage" ? "active Intake" : "Reload");
      expect(await s.q.select().from(s.t.heldInput)).toEqual([]);
      const e = s.t.event;
      expect(await s.q.select().from(e).where(eq(e.type, "held_input.held"))).toEqual([]);
    }
  } finally { db.close(); }
});

test("partial Intake edits enforce access before returning unchanged fields", async () => {
  const { db, s, person, edit, signIn, releaseId } = await fixture();
  try {
    const patch = (fields: unknown, caller = person) => editIntake(s, directory, caller, releaseId, fields);
    const before = await s.q.select().from(s.t.releaseIntake);
    const other = await signIn("other");
    for (const volume of ["Daily", "Weekly"])
      await expect(patch({ volume }, other)).rejects.toThrow("cannot edit");
    await expect(patch({ workspace: "live" })).rejects.toThrow("Unexpected");
    await expect(patch({ problem: " " })).rejects.toThrow("required");
    await expect(editIntake(s, { employment: async () => "suspended" }, person, releaseId, {})).rejects.toThrow("active staff");
    expect(await patch({ timePerItem: " One minute ", volume: "Daily\n" })).toMatchObject({ changed: [], revision: 1 });
    await openRelease(s, edit.initiative);
    expect(await patch({ title: "Stock review " })).toMatchObject({ changed: [], revision: 1 });
    await expect(patch({ title: "Other" })).rejects.toThrow("shared");
    await s.q.update(s.t.initiative).set({ smoke_run_id: crypto.randomUUID() });
    await expect(patch({})).rejects.toThrow("cannot edit");
    await s.q.update(s.t.initiative).set({ smoke_run_id: null });
    await s.q.update(s.t.initiativeRelease).set({ stage: 2 });
    for (const volume of ["Daily", "Weekly"])
      await expect(patch({ volume })).rejects.toThrow("active Intake");
    expect(await s.q.select().from(s.t.releaseIntake)).toEqual(before);
    expect(await s.q.select().from(s.t.event).where(eq(s.t.event.type, "jasper.write"))).toHaveLength(1);
  } finally { db.close(); }
});
