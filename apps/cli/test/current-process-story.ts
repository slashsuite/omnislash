import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest } from "../src/release-intake.ts";
import { processRecord, writeProcess, type Evidence } from "../src/current-process.ts";

export async function processStory(s: Store) {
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
    process = await login("process_owner"),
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
  for (const role of ["pm", "process_owner", "data_owner"] as const)
    await q
      .insert(t.projectRole)
      .values({ initiative_key: key, role, email: role + "@example.test", assigned_by: "CEO", assigned_at: at });
  const scope = { initiative: key, release: "R1", workspace: "live" } as const;
  const read = () => processRecord(s, releaseId);
  let revision = 0;
  const save = (evidence: Evidence, caller = pm, workspace: "live" | "test" = "live") =>
    writeProcess(s, directory, caller, { ...scope, workspace, revision, action: "save", evidence });
  const sign = (action: "process" | "data", caller = action === "process" ? process : data) =>
    writeProcess(s, directory, caller, { ...scope, revision, action });
  const field = { name: "Label", location: "Desk", source: "Register", sensitive: false, handling: "Retain" };
  const step = { path: "Main", step: "Print", lane: "Packing" };
  const original: Evidence = {
    steps: [step],
    exceptions: [],
    noExceptions: true,
    handoffs: [],
    noHandoffs: true,
    fields: [field],
  };
  await expect(save(original)).rejects.toThrow("stage");
  await q.update(t.initiativeRelease).set({ stage: 2 });
  await expect(sign("data")).rejects.toThrow("complete");
  await expect(save(original, process)).rejects.toThrow("owner");
  await expect(save(original, pm, "test")).rejects.toThrow("release");
  await expect(save(original, await login("pm", "jasper-smoke"))).rejects.toThrow();
  await expect(save({ ...original, fields: [{ ...field, value: "secret" }] } as unknown as Evidence)).rejects.toThrow();
  await expect(save({ ...original, steps: [{ ...step, step: "1234567890" }] }, pm, "test")).rejects.toThrow("release");
  expect(await q.select().from(t.heldInput)).toEqual([]);
  const racing: Store = {
    ...s,
    async txn(name, body) {
      if (name === "screen input") await q.update(t.staffRole).set({ ended_at: at });
      return s.txn(name, body);
    },
  };
  await expect(
    writeProcess(racing, directory, pm, {
      ...scope,
      revision,
      action: "save",
      evidence: {
        ...original,
        steps: [{ ...step, step: "1234567890" }],
      },
    }),
  ).rejects.toThrow("assignment");
  expect(await q.select().from(t.heldInput)).toEqual([]);
  await q.update(t.staffRole).set({ ended_at: null });
  const results = await Promise.allSettled([save(original), save(original)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect(save(original)).rejects.toThrow("Stale");
  revision++;
  await expect(sign("process", data)).rejects.toThrow("owner");
  await sign("process");
  expect((await read()).facts).toMatchObject({ processValidated: true, mapValidated: false, namesAndPlacesOnly: true });
  expect((await read()).process?.signer).toBe("process_owner");
  await sign("data");
  await expect(sign("data")).rejects.toThrow("Already");
  expect((await read()).checks.map((c) => [c.id, c.pass])).toEqual([
    ["process", true],
    ["map", true],
    ["baseline", false],
    ["sr1", false],
    ["content", true],
  ]);
  await save(original);
  expect(await read()).toMatchObject({ revision, facts: { processValidated: true, mapValidated: true } });
  await save({ ...original, steps: [{ ...step, phase: " " }], fields: [{ ...field, role: " ", flowStep: "" }] });
  const unchanged = await read();
  expect(unchanged).toMatchObject({ revision, facts: { processValidated: true, mapValidated: true } });
  expect(unchanged.evidence).toEqual(original);
  await expect(save({ ...original, steps: [{ ...step, extra: "Unknown" }] } as unknown as Evidence)).rejects.toThrow("Use only");
  for (const key of ["role", "flowStep"]) {
    for (const value of ["x".repeat(301), "two\nlines"]) {
      await expect(save({ ...original, fields: [{ ...field, [key]: value }] })).rejects.toThrow("Use only");
    }
  }
  let current = original;
  for (const [patch, shared] of [
    ...[{ role: "Clerk" }, { role: "Clerk", flowStep: "Before step 1" }, { location: "Shelf" }, { sensitive: true }, { handling: "Delete" }].map(
      (change): [Partial<Evidence>, boolean] => [{ fields: [{ ...field, ...change }] }, false],
    ),
    ...[
      { steps: [{ ...step, path: "Alternate" }] },
      { steps: [step, { ...step, step: "Check" }] },
      { steps: [{ ...step, step: "Check" }, step] },
      { steps: [{ ...step, step: "Check", phase: "Prepare" }, step] },
      { steps: [{ ...step, step: "Check", phase: "Review" }, step] },
      { steps: [{ ...step, step: "Check" }, { ...step, phase: "Review" }] },
      { steps: [{ ...step, step: "Check" }, step] },
      { exceptions: [{ exception: "Missing label" }], noExceptions: false },
      { handoffs: [{ today: "Desk", destination: "Queue" }], noHandoffs: false },
      { handoffs: [{ today: "Desk", destination: "Inbox" }] },
      { handoffs: [{ today: "Mail", destination: "Inbox" }] },
      { fields: [{ ...field, name: "Code" }] },
      { fields: [{ ...field, name: "Code", source: "Ledger" }] },
      { fields: [{ ...field, name: "Code", source: "Ledger" }, field] },
      { fields: [field] },
    ].map((change): [Partial<Evidence>, boolean] => [change, true]),
  ] as const) {
    current = { ...current, ...patch };
    await save(current);
    revision++;
    expect((await read()).evidence).toEqual(current);
    expect((await read()).facts).toMatchObject({ processValidated: !shared, mapValidated: false });
    if (shared) await sign("process");
    await sign("data");
    if (current.fields.length > 1) {
      await save({ ...current, fields: [...current.fields].reverse() });
      expect(await read()).toMatchObject({ revision, facts: { processValidated: true, mapValidated: true } });
    }
  }
  expect(await q.select().from(t.processValidation)).toHaveLength(revision * 2 - 5);
  expect((await q.select().from(t.initiativeRelease))[0]?.stage).toBe(2);
  await save({ ...current, noExceptions: false, exceptions: [], noHandoffs: false, handoffs: [] });
  revision++;
  await expect(sign("process")).rejects.toThrow("incomplete");
  await expect(sign("data")).rejects.toThrow("incomplete");
  await expect(save({ ...current, steps: [{ ...step, phase: "1234567890" }] })).rejects.toThrow("held");
  expect((await read()).facts.namesAndPlacesOnly).toBe(false);
  expect(JSON.stringify(await read())).not.toContain("1234567890");
  await expect(save(original)).rejects.toThrow("hold");
}
