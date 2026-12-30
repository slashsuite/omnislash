import { createItem } from "../src/items.ts";
import { freezeSnapshot } from "../src/package-snapshot.ts";
import { createInitiative, moveRelease } from "../src/releases.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { eq } from "drizzle-orm";
import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest } from "../src/release-intake.ts";
import { measureRecord, writeMeasure, type MeasureInput } from "../src/measure-definition.ts";

// Capture the actual result before measureRecord checks each signer's current assignment.
function observeSignatures(s: Store) {
  const reads: number[][] = [];
  const q = Object.create(s.q) as Store["q"];
  q.select = new Proxy(s.q.select, {
    apply(select, _, args) {
      const builder = Reflect.apply(select, s.q, args);
      const from = builder.from.bind(builder);
      builder.from = (table: unknown) => {
        const query = from(table);
        if (table !== s.t.measureSignature) return query;
        const execute = query.execute.bind(query);
        query.execute = async () => {
          const rows: { signature: { assignment_id: number } }[] = await execute();
          reads.push(rows.map(({ signature }) => signature.assignment_id).sort((a, b) => a - b));
          return rows;
        };
        return query;
      };
      return builder;
    },
  });
  return { store: { ...s, q }, reads };
}

export async function measureStory(s: Store, check?: (pass: boolean) => Promise<void>) {
  const { q, t } = s;
  const directory = { employment: async () => "active" as const };
  const login = async (name: string, subject = name) => ({
    personId: await createSigninSession(
      s,
      {
        google_sub: subject,
        email: name + "@example.test",
        name,
        hd: "example.test",
      },
      subject,
    ),
  });
  const pm = await login("pm"),
    owner = await login("business_owner"),
    data = await login("data_owner");
  const { key, releaseId } = await createRequest(s, directory, pm, {
    title: "Labels",
    business: "Shipping",
    problem: "Slow",
    volume: "Daily",
    whoToday: "Packers",
    success: "Faster",
    safeExample: "Box",
  });
  const at = new Date().toISOString();
  await q.insert(t.staffRole).values({ role: "pm", email: "pm@example.test", set_by: "CEO", set_at: at });
  for (const role of ["pm", "business_owner", "data_owner"] as const)
    await q
      .insert(t.projectRole)
      .values({ initiative_key: key, role, email: role + "@example.test", assigned_by: "CEO", assigned_at: at });
  const scope = { initiative: key, release: "R1", workspace: "live" } as const;
  const read = () => measureRecord(s, releaseId, directory);
  const change = {
    action: "define" as const,
    definition: {
      register: "Orders",
      countRule: "Once per order",
      exclusions: [],
      qualityLimits: ["No duplicates"],
      sample: "All orders",
      savingsFormula: "Time saved times rate",
      measures: [{ key: "Time", unit: "min" }],
    },
  };
  const save = (revision: number, caller = pm) => writeMeasure(s, directory, caller, { ...scope, revision, ...change });
  await expect(save(0)).rejects.toThrow();
  await q.update(t.initiativeRelease).set({ stage: 3 });
  await expect(save(0, data)).rejects.toThrow();
  const invalid = (patch: object, caller = pm) =>
    writeMeasure(s, directory, caller, { ...scope, revision: 0, ...patch } as MeasureInput);
  await expect(save(0, owner)).rejects.toThrow();
  await expect(save(0, await login("pm", "jasper-smoke"))).rejects.toThrow();
  for (const measures of [
    [{ key: "Time", unit: "min", day30: {} }],
    [
      { key: "Time", unit: "min" },
      { key: "time", unit: "hours" },
    ],
    [{ key: " ", unit: "days" }],
  ]) {
    await expect(invalid({ ...change, definition: { ...change.definition, measures } })).rejects.toThrow();
  }
  await expect(
    invalid({ ...change, workspace: "test", definition: { ...change.definition, sample: "1234567890" } }),
  ).rejects.toThrow();
  expect(await q.select().from(t.heldInput)).toHaveLength(0);
  const edits = await Promise.allSettled([save(0), save(0)]);
  expect(edits.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  const sign = (action: "sign_pm" | "sign_owner", revision: number, caller = action === "sign_pm" ? pm : owner) =>
    writeMeasure(s, directory, caller, { ...scope, action, revision });
  await expect(sign("sign_pm", 1)).rejects.toThrow();
  const day = { success: { op: "<", value: 5 }, failure: { op: ">=", value: 9 } } as const;
  const limits = { revision: 1, action: "limits", limits: [{ key: "Time", day30: day, day90: day }] };
  await expect(invalid(limits)).rejects.toThrow();
  for (const success of [
    { op: "=", value: 2 },
    { op: "<", value: NaN },
    { op: ">", value: Infinity },
  ]) {
    await expect(invalid({ ...limits, limits: [{ key: "Time", day30: { success } }] }, owner)).rejects.toThrow();
  }
  await expect(invalid({ ...limits, definition: change.definition }, owner)).rejects.toThrow();
  await writeMeasure(s, directory, owner, {
    ...scope,
    revision: 1,
    action: "limits",
    limits: [{ key: "Time", day30: day, day90: day }],
  });
  await Promise.all([sign("sign_owner", 2), sign("sign_pm", 2)]);
  await save(2);
  await invalid({ ...limits, revision: 2 }, owner);
  expect((await read()).definition).toMatchObject({
    ...change.definition,
    measures: [{ key: "Time", unit: "min", day30: day, day90: day }],
    pmSigned: true,
    ownerSigned: true,
  });
  expect((await read()).gaps).toEqual([]);
  await expect(sign("sign_pm", 2)).rejects.toThrow();
  await expect(save(1)).rejects.toThrow();

  await check?.(true);
  await q.update(t.projectRole).set({ ended_at: at }).where(eq(t.projectRole.role, "business_owner"));
  await check?.(false);
  expect(await read()).toMatchObject({ owner: null, pm: { name: "pm" } });
  await expect(sign("sign_owner", 2)).rejects.toThrow();
  await q.insert(t.projectRole).values({
    initiative_key: key,
    role: "business_owner",
    email: "data_owner@example.test",
    assigned_by: "CEO",
    assigned_at: at,
  });
  await sign("sign_owner", 2, data);
  await check?.(true);
  await q.update(t.staffRole).set({ ended_at: at });
  expect(await read()).toMatchObject({ pm: null, owner: { name: "data_owner" } });
  await q.insert(t.staffRole).values({ role: "pm", email: "pm@example.test", set_by: "CEO", set_at: at });
  await check?.(false);
  await sign("sign_pm", 2);
  await check?.(true);
  expect(await q.select().from(t.measureSignature)).toHaveLength(4);
  const correct = (revision: number, patch: object) =>
    invalid({ ...change, revision, definition: { ...change.definition, ...patch } });
  await correct(2, { sample: "Every team" });
  expect(await read()).toMatchObject({ pm: null, owner: null, complete: true });
  await check?.(false);
  const attempts = await Promise.allSettled([sign("sign_pm", 3), sign("sign_pm", 3)]);
  expect(attempts.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  await sign("sign_owner", 3, data);
  // Callback consumers expect a single initiative. Only the store wrappers add a second one.
  if (!check) {
    const current = await q.select().from(t.measureSignature).where(eq(t.measureSignature.revision, 3));
    expect(current).toHaveLength(2);
    const other = await createInitiative(s, { title: "Returns", business: "Shipping", workspace: "live" });
    const [foreignOwner] = await q.insert(t.projectRole).values({
      initiative_key: other.key,
      role: "business_owner",
      email: "data_owner@example.test",
      assigned_by: "CEO",
      assigned_at: at,
    }).returning({ id: t.projectRole.id });
    await q.insert(t.measureSignature).values({
      release_id: releaseId, revision: 3, assignment_id: foreignOwner!.id, person_id: data.personId, signed_at: at,
    });
    const observed = observeSignatures(s);
    expect(await measureRecord(observed.store, releaseId, directory)).toMatchObject({
      revision: 3, pm: { name: "pm" }, owner: { name: "data_owner" },
    });
    expect(observed.reads).toEqual([current.map((row) => row.assignment_id).sort((a, b) => a - b)]);
  }

  const doc = await createItem(s, { type: "reference", title: "Package" });
  const freeze = () => freezeSnapshot(s, { directory }, pm, { releaseId, doc, docVersion: 1 });
  async function refuse(snapshotId: string) {
    await moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
    await refusePlan(s, { directory }, data, { releaseId, snapshotId, reason: "Review the sample" });
  }
  const first = await freeze();
  await expect(save(3)).rejects.toThrow("Release frozen.");
  expect((await read()).definition).toBeNull();
  await check?.(false);
  await refuse(first.id);
  await save(3);
  expect(await read()).toMatchObject({ revision: 4, pm: null, owner: null });
  await sign("sign_owner", 4, data);
  await sign("sign_pm", 4);
  await check?.(true);
  const second = await freeze();
  await expect(save(4)).rejects.toThrow("Release frozen.");
  await expect(correct(4, { sample: "1234567890" })).rejects.toThrow("Release frozen.");
  await check?.(false);
  expect(await q.select().from(t.packageSnapshot)).toHaveLength(2);
  await refuse(second.id);
  await correct(4, { measures: [{ key: "Time", unit: "hours" }] });
  expect((await read()).definition?.measures).toEqual([{ key: "Time", unit: "hours" }]);
  await invalid({ ...limits, revision: 5, limits: [{ key: "Time", day30: day }] }, data);
  await expect(sign("sign_owner", 6, data)).rejects.toThrow();
  await correct(6, { measures: [{ key: "Speed", unit: "hours" }] });
  expect((await read()).definition?.measures).toEqual([{ key: "Speed", unit: "hours" }]);
  expect(await q.select().from(t.measureRevision)).toHaveLength(7);
  expect(
    (await q.select().from(t.event)).some((e) => e.type === "jasper.write" && e.payload?.includes("measure.sign_pm")),
  ).toBe(true);
  for (const [n, patch] of [
    { register: "Ledger" },
    { countRule: "Once per team" },
    { exclusions: ["Training"] },
    { qualityLimits: [] },
    { savingsFormula: "Minutes saved times rate" },
  ].entries()) {
    await correct(7 + n, patch);
    expect((await read()).definition).toMatchObject(patch);
  }
  await expect(correct(5, { sample: "1234567890" })).rejects.toThrow("Stale");
  await expect(correct(12, { sample: "1234567890" })).rejects.toThrow("held");
  await expect(save(12)).rejects.toThrow("Release on hold.");
}
