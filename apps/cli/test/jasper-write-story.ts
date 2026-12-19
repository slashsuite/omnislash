import { expect } from "bun:test";
import { eq, getTableColumns, like, or } from "drizzle-orm";
import { localPlans } from "../src/commands/plan.ts";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { jasperWrite } from "../src/jasper-write.ts";
import { assignProjectRole, bootstrapCeo, setCompanyRole, type StaffDirectory } from "../src/staff.ts";
import { testId } from "./held-input-story.ts";
import { at, ceo, initiative, key, sponsor } from "./staff-story.ts";

export async function absent(s: Store, text: string) {
  for (const table of [s.t.event, s.t.heldInput]) {
    const columns = Object.values(getTableColumns(table)).filter(c => c.dataType === "string");
    expect(await s.q.select().from(table).where(or(...columns.map(c => like(c, `%${text}%`))))).toEqual([]);
  }
}

export async function stamps(s: Store, by: string) {
  const e = s.t.event;
  const rows = await s.q.select().from(e).where(eq(e.type, "jasper.write")).orderBy(e.id);
  return rows.filter(r => r.actor === by).map(r => JSON.parse(r.payload!).write);
}

export async function jasperWriteStory(s: Store) {
  const e = s.t.event;
  const events = (type: string) => s.q.select().from(e).where(eq(e.type, type));
  const holds = () => s.q.select().from(s.t.heldInput);
  const bare = { by: "admin" };
  const draft = { name: "plan.add", target: "planning:add", texts: {} };
  const decision = { ...draft, decision: "release_held_input" } as const;
  const owner = { ...draft, owner: "discovery_budget", releaseId: key + "/R1" } as const;
  const flow = { ...draft, decision: "start_discovery", releaseId: owner.releaseId } as const;
  let calls = 0;
  const save = async () => ++calls;
  expect(await jasperWrite(s, {}, bare, draft, save)).toBe(1);
  const [first] = await events("jasper.write");
  expect(first?.actor).toBe("admin");
  expect(JSON.parse(first!.payload!)).toMatchObject({ session: false, write: draft.name, target: draft.target });
  for (const spec of [decision, owner])
    await expect(jasperWrite(s, {}, bare, { ...spec, texts: { title: "1234567890" } }, save)).rejects.toThrow("signed-in person");
  expect(await holds()).toEqual([]);
  expect(await s.q.select().from(e)).toHaveLength(1);

  const personId = await createSigninSession(s, { google_sub: "staff", email: sponsor, name: "Director", hd: "example.test" }, "token");
  const person = { personId };
  const directory: StaffDirectory = { employment: async () => "active" };
  await expect(jasperWrite(s, {}, person, draft, save)).rejects.toThrow("directory");
  await expect(jasperWrite(s, { directory: { employment: async () => "suspended" } }, person, draft, save)).rejects.toThrow("active staff");
  await expect(jasperWrite(s, { directory }, { personId: -1 }, draft, save)).rejects.toThrow("active staff");
  await initiative(s, key, 14);
  await bootstrapCeo(s, directory, ceo, at);
  await expect(jasperWrite(s, { directory }, person, decision, save)).rejects.toThrow("Decision role");
  await expect(jasperWrite(s, { directory }, person, owner, save)).rejects.toThrow("Write owner");
  await expect(jasperWrite(s, { directory }, person, flow, save)).rejects.toThrow("Decision role");
  expect(calls).toBe(1);
  await setCompanyRole(s, directory, ceo, "io", sponsor, at);
  await assignProjectRole(s, directory, ceo, key, "sponsor", sponsor, at);
  for (const spec of [decision, owner, flow]) await jasperWrite(s, { directory }, person, spec, save);
  const audit = await events("jasper.write");
  expect(audit).toHaveLength(4);
  for (const row of audit.filter(r => r.actor !== "admin")) {
    expect(row.actor).toBe(`person:${personId}`);
    expect(JSON.parse(row.payload!)).toMatchObject({ session: true, person_id: personId, accountable: sponsor });
  }

  const write = (texts: object) => jasperWrite(s, {}, bare, { ...draft, texts }, save);
  const reference = "1234567890";
  await expect(write({ title: testId(), owner: testId() })).rejects.toThrow("Looks like an ID number");
  expect(await events("content.refused")).toHaveLength(1);
  await expect(write({ owner: reference, title: testId() })).rejects.toThrow("ID number");
  await expect(localPlans(s, bare).set(reference, { title: testId() })).rejects.toThrow("ID number");
  expect(await holds()).toEqual([]);
  await absent(s, testId());
  await absent(s, reference);
  await expect(write({ title: reference })).rejects.toThrow("held for the information officer");
  const rows = await holds();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ state: "held", body: reference, target: "planning:add:title" });
  const { body, ...metadata } = rows[0]!;
  expect(JSON.stringify([metadata, await s.q.select().from(e)])).not.toContain(body!);
  const failure = await write({ clear: [reference], owner: "1234567891" }).catch((err: Error) => err.message);
  const all = await holds();
  expect(all).toHaveLength(3);
  for (const row of all.filter(r => r.id !== rows[0]!.id)) expect(String(failure)).toContain(row.id);
  await expect(localPlans(s, bare).set(reference, { title: "1234567891" })).rejects.toThrow("hold ");
  expect((await holds()).filter(row => row.target.startsWith("planning:set:")).map(row => row.target).sort())
    .toEqual(["planning:set:id", "planning:set:title"]);
  expect(calls).toBe(4);
  await expect(jasperWrite(s, {}, bare, draft, async tx => {
    await initiative(tx, "PRJ-33", 33);
    throw new Error("failed save");
  })).rejects.toThrow("failed save");
  expect(await s.q.select().from(s.t.initiative)).toHaveLength(1);
  expect(await events("jasper.write")).toHaveLength(4);
}
