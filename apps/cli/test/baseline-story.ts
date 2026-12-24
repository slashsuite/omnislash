import { eq } from "drizzle-orm";
import { writeBaseline, baselineView } from "../src/baseline.ts";
import { staffStatus } from "../src/staff-records.ts";
import { openChecklist, markDiscovery, recordItem, signItem } from "../src/popia.ts";
import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest } from "../src/release-intake.ts";
import { writeProcess, type Evidence } from "../src/current-process.ts";

export async function baselineStory(s: Store, workspace: "live" | "test" = "test") {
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
    workspace,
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
  for (const role of ["pm", "business_owner", "process_owner", "data_owner"] as const)
    await q
      .insert(t.projectRole)
      .values({ initiative_key: key, role, email: role + "@example.test", assigned_by: "CEO", assigned_at: at });
  const scope = { initiative: key, release: "R1", workspace } as const;

  let revision = 0;
  const save = (evidence: Evidence, caller = pm, workspace: "live" | "test" = "test") =>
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
  const io = await login("io"),
    owner = await login("business_owner");
  await q.insert(t.staffRole).values({ role: "io", email: "io@example.test", set_by: "CEO", set_at: at });
  await q.update(t.initiativeRelease).set({ stage: 2 });
  const now = workspace === "live" ? () => new Date("2026-11-04T09:00Z") : undefined;
  const read = () => baselineView(s, scope, now);
  const act = async (
    action: Parameters<typeof writeBaseline>[3]["action"],
    who = pm,
    version?: Awaited<ReturnType<typeof read>>["version"],
    db = s,
  ) => writeBaseline(db, directory, who, { ...scope, version: version ?? (await read()).version, action }, now);
  const totals = {
    type: "totals",
    cases: 60,
    people: 4,
    median: 6.1,
    source: "Work register",
    method: "Timed cases",
    measuredBy: "PM with team",
  } as const;
  const signPM = { type: "sign" } as const,
    agree = { type: "agree" } as const;
  await expect(act(totals)).rejects.toThrow();
  const initial = (await read()).version;
  await expect(
    writeBaseline(s, directory, pm, { ...scope, workspace: workspace === "live" ? "test" : "live", version: initial, action: { type: "record" } }),
  ).rejects.toThrow();
  await expect(act({ type: "record" }, pm, { ...initial, id: key + "/R2" })).rejects.toThrow();
  await expect(act({ type: "record" }, await login("pm", "jasper-smoke"))).rejects.toThrow();
  await act({ type: "record" });
  await expect(act({ type: "approve" })).rejects.toThrow();
  await act({ type: "approve" }, io);
  await expect(act({ type: "collect" })).rejects.toThrow();
  const manager = { email: "pm@example.test", roles: ["pm" as const], session: true };
  await openChecklist(s, scope, manager);
  await markDiscovery(s, scope, ["POP-1"], manager);
  await recordItem(s, scope, "POP-1", { applicable: false, reason: "Synthetic" }, manager, 2);
  await signItem(
    s,
    scope,
    "POP-1",
    { decision: "not_applicable" },
    { email: "io@example.test", roles: ["io"], session: true },
    3,
  );

  if (workspace === "live") {
    const missing = () => new Date("2027-12-31T22:00Z");
    const reason = "No public holiday calendar for 2028";
    const view = await baselineView(s, scope, missing);
    expect(view).toMatchObject({ allowed: false, next: reason });
    for (const action of [{ type: "collect" }, totals, signPM, agree] as const) {
      await expect(writeBaseline(s, directory, pm, { ...scope, version: view.version, action }, missing))
        .rejects.toThrow(reason);
    }
    expect(await read()).toMatchObject({ allowed: true, next: "PM to start collection" });
    await act({ type: "collect" });
    expect((await read()).firstUse).toBe("2026-11-04");
    return;
  }
  await act({ type: "collect" });
  const [collected] = await q.select().from(t.staffRecord);
  const rule = JSON.parse(collected!.evidence);
  const yesterday = new Date(Date.parse(rule.approvedOn) - 86400000).toISOString().slice(0, 10);
  await q.update(t.staffRecord).set({ evidence: JSON.stringify({ ...rule, firstUse: yesterday }) });
  await expect(act(totals)).rejects.toThrow("Check SR-1");
  await q.update(t.staffRecord).set({ evidence: collected!.evidence });
  await expect(act({ ...totals, people: 1 })).rejects.toThrow();
  await expect(act({ ...totals, rows: ["secret"] } as typeof totals)).rejects.toThrow();
  for (const field of ["source", "method", "measuredBy", "cases", "people", "median"]) {
    await expect(act({ ...totals, [field]: "" })).rejects.toThrow();
  }
  await act(totals);
  await expect(act(signPM)).rejects.toThrow();
  await save(original);
  revision++;
  await sign("process");
  await expect(act(signPM)).rejects.toThrow();
  await sign("data");
  await expect(act(agree, owner)).rejects.toThrow();
  await act(signPM);
  const stale = (await read()).version;
  await act({ ...totals, cases: 61 });
  await expect(act(agree, owner, stale)).rejects.toThrow();
  await expect(act(agree, owner)).rejects.toThrow();
  await act(signPM);
  await save({ ...original, fields: [{ ...field, location: "Store" }] });
  revision++;
  await sign("data");
  await expect(act(agree, owner)).rejects.toThrow();
  await expect(act({ ...totals, method: "Estimate" })).rejects.toThrow("Invalid team totals");
  await expect(act({ ...totals, source: "Owner estimate" })).rejects.toThrow("Invalid team totals");
  await act({ ...totals, method: "Estimate", source: "Owner estimate" });
  await act(signPM);
  await expect(act(agree)).rejects.toThrow();
  const [staff] = await q.select().from(t.staffRecord);
  const originalStaff = JSON.parse(staff!.evidence);
  for (const change of [{ contested: true }, { approvedOn: "2099-01-01" }, { approvedOn: undefined }]) {
    await q.update(t.staffRecord).set({ evidence: JSON.stringify({ ...originalStaff, ...change }) });
    await expect(act(agree, owner)).rejects.toThrow();
  }
  await q.update(t.staffRecord).set({ evidence: staff!.evidence });
  await q.update(t.popiaItem).set({ discovery: 0 });
  await expect(act(agree, owner)).rejects.toThrow();
  await q.update(t.popiaItem).set({ discovery: 1 }).where(eq(t.popiaItem.pop_id, "POP-1"));
  await q
    .insert(t.heldInput)
    .values({
      id: "blocked",
      target: "intake:" + releaseId,
      kind: "number",
      state: "held",
      held_by: "PM",
      held_at: at,
      expires_at: "2099-01-01T00:00:00.000Z",
    });
  await expect(act(agree, owner)).rejects.toThrow("hold");
  await q.delete(t.heldInput);
  const fail: Store = {
    ...s,
    txn(name, body) {
      return s.txn(name, async (tx) => {
        const result = await body(tx);
        if (name === "baseline.agree") throw Error("rollback");
        return result;
      });
    },
  };
  await expect(act(agree, owner, undefined, fail)).rejects.toThrow("rollback");
  expect((await staffStatus(s, releaseId, "SR-1")).endsOn).toBeUndefined();
  const current = (await read()).version;
  const results = await Promise.allSettled([act(agree, owner, current), act(agree, owner, current)]);
  expect((await read()).evidence?.method).toBe("Estimate");
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect((await q.select().from(t.initiativeRelease))[0]?.stage).toBe(3);
  expect(await q.select().from(t.baselineSignature)).toHaveLength(4);
  const audit = (await q.select().from(t.event).where(eq(t.event.type, "jasper.write")))
    .map(row => JSON.parse(row.payload!));
  expect(audit.filter(e => e.write === "baseline.agree")).toHaveLength(1);
  expect(audit.filter(e => e.write === "staff.baselineAgreed")).toEqual([
    expect.objectContaining({ target: "staff-record:" + releaseId + ":SR-1:3", person_id: owner.personId }),
  ]);
  expect((await staffStatus(s, releaseId, "SR-1")).endsOn).toBeTruthy();
}
