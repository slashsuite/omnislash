import { testId } from "./held-input-story.ts";
import { stamps } from "./jasper-write-story.ts";
import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import {
  addCapability,
  writeCapability,
  setCapability,
  recordNeed,
  confirmNeed,
  proposeProvider,
  listCapabilities,
  showCapability,
} from "../src/capabilities.ts";

export async function capabilityStory(s: Store) {
  const key = "id-ocr";
  const pm = { by: "PM", on: "2027-01-07" };
  const a = { ...pm, initiative: "PRJ-14", release: "R1" };
  const b = { ...a, initiative: "PRJ-9" };
  const proposal = { ...pm, initiative: "PRJ-21", on: "2027-01-09" };
  const first = { ...a, stage: "scoping", on: "2027-01-08" };
  const second = { ...b, stage: "scoping", on: proposal.on };
  const add = { ...pm, name: "ID OCR" };
  expect(await addCapability(s, key, add)).toMatchObject({
    provider_kind: "none",
    provider: null,
    state: "proposed",
    recorded_by: "PM",
    recorded_on: pm.on,
  });
  await recordNeed(s, key, a);
  await recordNeed(s, key, b);
  const initial = await showCapability(s, key);
  expect(initial.needs).toHaveLength(2);
  expect(initial.confirmed_needs).toHaveLength(0);
  expect(initial.provider_proposal_due).toBe(false);
  await confirmNeed(s, key, first);
  expect((await showCapability(s, key)).confirmed_needs).toHaveLength(1);
  await expect(proposeProvider(s, key, proposal)).rejects.toThrow("distinct initiatives");
  await expect(confirmNeed(s, key, first)).rejects.toThrow("already confirmed");
  await expect(confirmNeed(s, key, { ...second, stage: "intake" })).rejects.toThrow("5.14");
  await expect(confirmNeed(s, key, { ...second, initiative: proposal.initiative })).rejects.toThrow("need first");
  await confirmNeed(s, key, second);
  expect((await listCapabilities(s))[0]?.provider_proposal_due).toBe(true);
  await proposeProvider(s, key, proposal);
  expect(await showCapability(s, key)).toMatchObject({
    proposal_initiative: "PRJ-21",
    proposal_by: "PM",
    proposal_on: proposal.on,
    provider_proposal_due: false,
  });
  await expect(proposeProvider(s, key, proposal)).rejects.toThrow("already recorded");
  await addCapability(s, "sa-id-checksum", {
    by: "PM",
    on: proposal.on,
    name: "SA ID checksum check",
    provider_kind: "release",
    provider: "PRJ-14/R1",
  });
  await addCapability(s, "e-signature", {
    by: "PM",
    on: proposal.on,
    name: "E-signature",
    provider_kind: "vendor",
    provider: "in use by PRJ-6",
    state: "live",
  });
  await expect(proposeProvider(s, "e-signature", proposal)).rejects.toThrow("vendor");
  await setCapability(s, key, {
    by: "PM",
    on: "2027-03-09",
    provider_kind: "provider_project",
    provider: "PRJ-21",
    state: "live",
  });
  expect(await listCapabilities(s)).toMatchObject([
    { key: "e-signature", provider_kind: "vendor", state: "live", confirmed_needs: [] },
    {
      key,
      provider_kind: "provider_project",
      provider: "PRJ-21",
      state: "live",
      updated_by: "PM",
      updated_on: "2027-03-09",
      confirmed_needs: [
        { initiative: a.initiative, release: "R1", confirmed_on: first.on },
        { initiative: b.initiative, release: "R1", confirmed_on: second.on },
      ],
    },
    {
      key: "sa-id-checksum",
      provider_kind: "release",
      provider: "PRJ-14/R1",
      recorded_on: proposal.on,
      state: "proposed",
      confirmed_needs: [],
    },
  ]);
  await expect(addCapability(s, key, add)).rejects.toThrow("Duplicate");
  for (const bad of ["checks", "matches", "bad_key"]) await expect(addCapability(s, bad, add)).rejects.toThrow("key");
  await expect(recordNeed(s, key, a)).rejects.toThrow("Duplicate need");
  await expect(recordNeed(s, "missing", a)).rejects.toThrow("Unknown");
  await expect(recordNeed(s, key, { ...a, initiative: "prj14" })).rejects.toThrow("initiative");
  await expect(recordNeed(s, key, { ...a, release: "1" })).rejects.toThrow("release");
  for (const on of ["9 Jan", "2027-02-29"])
    await expect(addCapability(s, "bad", { ...add, on })).rejects.toThrow("day");
  await expect(addCapability(s, "bad", { ...add, provider_kind: "vendor" })).rejects.toThrow("provider");
  const events = await s.q.select().from(s.t.event).where(eq(s.t.event.source, "capability")).orderBy(s.t.event.id);
  expect(events.map((e) => e.type)).toEqual([
    "capability_added",
    "need_recorded",
    "need_recorded",
    "need_confirmed",
    "need_confirmed",
    "provider_proposed",
    "capability_added",
    "capability_added",
    "capability_set",
  ]);
  for (const e of events) {
    expect(e.actor).toBe("PM");
    expect(JSON.parse(e.payload!).recorded_by).toBe("PM");
  }
  for (const need of [first, { ...first, release: "R2" }, second]) {
    await recordNeed(s, "sa-id-checksum", need);
    await confirmNeed(s, "sa-id-checksum", need);
    expect((await showCapability(s, "sa-id-checksum")).provider_proposal_due).toBe(need === second);
  }
  await setCapability(s, "sa-id-checksum", { ...pm, provider_kind: "provider_project", provider: "PRJ-21" });
  await expect(proposeProvider(s, "sa-id-checksum", proposal)).rejects.toThrow("provider_project");
  expect(await setCapability(s, "sa-id-checksum", { ...pm, provider_kind: "none" })).toMatchObject({ provider: null });

  const caller = { by: "admin" };
  const before = await listCapabilities(s);
  await expect(writeCapability(s, caller, "add", "safe", { ...add, name: testId() })).rejects.toThrow("ID number");
  await expect(writeCapability(s, caller, "add", testId(), add)).rejects.toThrow("ID number");
  await expect(writeCapability(s, caller, "add", "1234567890", add)).rejects.toThrow("hold ");
  expect(await s.q.select().from(s.t.heldInput)).toMatchObject([{ target: "capability:add:key" }]);
  expect(await listCapabilities(s)).toEqual(before);
  await writeCapability(s, caller, "add", "safe", add);
  const saved = await showCapability(s, "safe");
  await expect(writeCapability(s, caller, "set", "safe", { ...pm, provider: "1234567890" })).rejects.toThrow("hold ");
  await expect(writeCapability(s, caller, "needs", "safe", { ...a, by: testId() })).rejects.toThrow("ID number");
  expect(await showCapability(s, "safe")).toEqual(saved);
  const added = await s.q.select().from(s.t.event).where(eq(s.t.event.type, "capability_added"));
  expect(added.find(r => JSON.parse(r.payload!).key === "safe")?.actor).toBe("PM");
  expect(await stamps(s, "admin")).toEqual(["capability.add"]);
}
