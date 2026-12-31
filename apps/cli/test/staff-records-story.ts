import { discoveryHistory, saveDiscovery } from "../src/discovery-decision.ts";
import { fictional } from "./discovery-decision-story.ts";
import { saCalendar } from "../src/sa-holidays.ts";
import { eq } from "drizzle-orm";
import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { createSigninSession } from "../src/jasper-signin.ts";
import { createRequest } from "../src/release-intake.ts";
import {
  type Action,
  staffCollectionAllowed,
  staffWorkList,
  staffStatus,
  writeStaffRecord,
} from "../src/staff-records.ts";
import { openChecklist, markDiscovery, recordItem, signItem } from "../src/popia.ts";

export const cases = [
  "lifecycle",
  "cancel",
  "close",
  "policy first",
  "end first",
  "pending deputy",
  "pending unused",
  "approved unused",
] as const;
export async function staffStory(s: Store, scenario: (typeof cases)[number]) {
  const cancel = scenario === "cancel" || scenario === "close";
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
    io = await login("io");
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
  await q.insert(t.staffRole).values({ role: "io", email: "io@example.test", set_by: "CEO", set_at: at });
  await q.update(t.initiativeRelease).set({ stage: 2 });
  let date = "2026-12-07";
  const calendar = { now: () => new Date(date + "T12:00Z"), confirmed: true, holidays: new Set(["2027-03-22"]) };
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const policy = {
    purpose: "Baseline timing",
    ground: "s11(1)(f)",
    reason: "Compare elapsed time",
    readers: "Owners",
    notice: "Staff briefing",
    access: "Help desk",
    correction: "Request review",
    restriction: "Suspend processing",
    copies: [a, b],
  } as const;
  const record = { action: "record" as const, policy: { ...policy, copies: [a, b] } };
  let rule: "SR-1" | "SR-4" = "SR-1";
  const status = () => staffStatus(s, releaseId, rule, calendar);
  const work = () => staffWorkList(s, directory, io, calendar);
  const write = (revision: number, change: Action, who = io) =>
    writeStaffRecord(s, directory, who, { ...scope, rule, revision, ...change }, calendar);
  const allowed = (revision: number) => staffCollectionAllowed(s, { ...scope, rule, revision }, calendar);
  if (scenario === "pending deputy") {
    await q.insert(t.staffGrant).values({
      kind: "deputy_io",
      grantee: "pm@example.test",
      appointed_by: "CEO",
      appointed_at: "2026-01-01T00:00:00.000Z",
    });
    await write(0, record, pm);
    await write(1, { action: "object" }, pm);
    await expect(write(2, { action: "dismiss" }, pm)).rejects.toThrow();
    await expect(write(2, { action: "uphold" }, pm)).rejects.toThrow();
    expect(await status()).toMatchObject({ revision: 2, objection: "pending" });
    await write(2, { action: "dismiss" });
    await write(3, { action: "contest" }, pm);
    for (const [revision, change] of [
      [4, { action: "correct", copy: a }],
      [5, { action: "correct", copy: b }],
      [6, { action: "notice" }],
      [7, { action: "lift" }],
    ] as const) {
      await expect(write(revision, change, pm)).rejects.toThrow();
      await write(revision, change);
    }
    await write(8, { action: "dates", dates: { cancel: date } }, pm);
    const retain = { action: "retain", reason: "Statutory duty", until: "2026-12-08" } as const;
    await expect(write(9, retain, pm)).rejects.toThrow();
    await write(9, retain);
    date = retain.until;
    await expect(write(10, { action: "review" }, pm)).rejects.toThrow();
    await write(10, { action: "review" });
    await expect(write(11, { action: "delete", copy: a }, pm)).rejects.toThrow();
    const stamp = (await q.select().from(t.event)).find((row) => row.payload?.includes('"write":"staff.record"'))!;
    const { id, ...duplicate } = stamp;
    await q.insert(t.event).values(duplicate);
    await expect(write(11, { action: "delete", copy: a })).rejects.toThrow();
    await q.delete(t.event).where(eq(t.event.payload, stamp.payload!));
    await expect(write(11, { action: "delete", copy: a })).rejects.toThrow();
    expect((await status()).revision).toBe(11);
    return;
  }
  if (scenario === "pending unused" || scenario === "approved unused") {
    rule = "SR-4";
    await write(0, { action: "unused" }, pm);
    await write(1, { action: "dates", dates: { applicationEnd: "2027-04-01" } }, pm);
    if (scenario === "approved unused") await write(2, { action: "approve" });
    date = "2027-04-01";
    const [stored] = await q.select().from(t.staffRecord);
    expect(stored!.evidence).not.toMatch(/example.test|person:|applicationEndBy|"maker"/);
    expect((await status()).expired).toBe(true);
    expect(await work()).toEqual([]);
    return;
  }
  if (scenario === "policy first" || scenario === "end first") {
    rule = "SR-4";
    const successor = await login("successor");
    await q.insert(t.staffRole).values({ role: "pm", email: "successor@example.test", set_by: "CEO", set_at: at });
    for (const grantee of ["pm@example.test", "successor@example.test"]) {
      await q.insert(t.staffGrant).values({
        kind: "deputy_io",
        grantee,
        appointed_by: "CEO",
        appointed_at: "2026-01-01T00:00:00.000Z",
      });
    }
    const dates = { action: "dates", dates: { applicationEnd: "2027-04-01" } } as const;
    await write(0, scenario === "policy first" ? record : { action: "unused" }, pm);
    if (scenario === "end first") await write(1, dates, pm);
    await q.update(t.projectRole).set({ email: "successor@example.test" }).where(eq(t.projectRole.role, "pm"));
    if (scenario === "policy first") await write(1, dates, successor);
    else await write(2, record, successor);
    const revision = (await status()).revision;
    await expect(write(revision, { action: "approve" }, pm)).rejects.toThrow();
    await expect(write(revision, { action: "approve" }, successor)).rejects.toThrow();
    await write(revision, { action: "approve" }, io);
    expect(await allowed(revision + 1)).toBe(true);
    return;
  }
  expect((await status()).applicability).toBe("unknown");
  await expect(write(0, record)).rejects.toThrow();
  await expect(
    writeStaffRecord(s, directory, pm, { ...scope, workspace: "test", rule, revision: 0, ...record }, calendar),
  ).rejects.toThrow();
  await expect(write(0, record, await login("pm", "jasper-smoke"))).rejects.toThrow();
  await expect(
    write(0, { ...record, policy: { ...record.policy, notice: "4111111111111111" } }, pm),
  ).rejects.toThrow();
  // A concurrent revision between preflight and screening must not create a hold.
  const racing: Store = {
    ...s,
    async txn(name, body) {
      if (name === "screen input") await write(0, record, pm);
      return s.txn(name, body);
    },
  };
  await expect(
    writeStaffRecord(
      racing,
      directory,
      pm,
      {
        ...scope,
        rule,
        revision: 0,
        ...record,
        policy: { ...record.policy, purpose: "1234567890" },
      },
      calendar,
    ),
  ).rejects.toThrow("stale");
  expect(await q.select().from(t.heldInput)).toEqual([]);
  expect((await status()).revision).toBe(1);
  await expect(write(1, { action: "approve" }, pm)).rejects.toThrow();
  await expect(write(0, { action: "approve" })).rejects.toThrow();
  const race = await Promise.allSettled([write(1, { action: "approve" }), write(1, { action: "approve" })]);
  expect(race.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect((await status()).approvedOn).toBe("2026-12-07");
  expect((await staffStatus(s, releaseId, "SR-4", calendar)).usable).toBe(false);
  expect((await staffStatus(s, key + "/R2", rule, calendar)).usable).toBe(false);
  expect(await allowed(2)).toBe(false);
  await expect(write(2, { action: "collect" }, pm)).rejects.toThrow();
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
  date = "2026-12-08";
  expect(await allowed(2)).toBe(true);
  expect(await staffCollectionAllowed(s, { ...scope, rule, revision: 2 })).toBe(false);
  if (scenario === "lifecycle") {
    const { revision, expected, version } = await discoveryHistory(s, directory, pm, scope);
    await saveDiscovery(s, directory, pm, { ...scope, revision, expected, version,
      decision: { answer: "no", scope: fictional, reason: "Fictional only" } });
    expect(await allowed(2)).toBe(false);
    await expect(write(2, { action: "collect" }, pm)).rejects.toThrow();
    await saveDiscovery(s, directory, pm, { ...scope, revision, expected, version: version + 1,
      decision: { answer: "yes", scope: { ...fictional, use: "Timing", additional: "yes" },
        information: "Staff times", purpose: "Measure delays", selected: ["POP-2"] } });
    expect(await allowed(2)).toBe(false);
    await recordItem(s, scope, "POP-2", { applicable: false, reason: "Synthetic" }, manager, 1);
    await signItem(s, scope, "POP-2", { decision: "not_applicable" }, { email: "io@example.test", roles: ["io"], session: true }, 2);
    expect(await allowed(2)).toBe(true);
  }
  await write(2, { action: "collect" }, pm);
  await expect(write(3, { action: "unused" }, pm)).rejects.toThrow();
  await write(3, { action: "contest" }, pm);
  expect(await allowed(4)).toBe(false);
  await write(4, { action: "correct", copy: a });
  await expect(write(5, { action: "notice" })).rejects.toThrow();
  await write(5, { action: "correct", copy: b });
  await expect(write(6, { action: "lift" })).rejects.toThrow();
  await write(6, { action: "notice" });
  await write(7, { action: "lift" });
  date = "2026-12-19";
  if (cancel) {
    await expect(write(8, { action: "dates", dates: { baselineAgreed: "2026-12-20" } }, pm)).rejects.toThrow();
  }
  await write(8, { action: "dates", dates: { baselineAgreed: date } }, pm);
  expect((await status()).endsOn).toBe("2027-03-19");
  if (cancel) {
    await write(9, { action: "dates", dates: { baselineAgreed: "2026-12-18" } }, pm);
    expect((await status()).endsOn).toBe("2027-03-18");
    await write(10, { action: "dates", dates: { cancel: "2026-12-23", close: "2026-12-25" } }, pm);
    expect((await status()).endsOn).toBe("2026-12-23");
    await write(11, { action: "dates", dates: { [scenario]: "2026-12-21" } }, pm);
    expect(await allowed(12)).toBe(true);
    calendar.now = () => new Date("2026-12-20T22:00:00Z");
    await expect(write(12, { action: "dates", dates: { [scenario]: "2026-12-22" } }, pm)).rejects.toThrow();
    await expect(write(12, { action: "dates", dates: { baselineAgreed: date } }, pm)).rejects.toThrow();
    expect(await allowed(12)).toBe(false);
    expect((await work())[0]?.expiry?.due).toBe("2026-12-21");
    return;
  }
  rule = "SR-4";
  await write(0, { action: "unused" }, pm);
  expect((await status()).fact).toEqual({ used: true });
  await write(1, { action: "approve" });
  expect((await status()).fact).toEqual({ used: false });
  expect(await allowed(2)).toBe(false);
  date = "2027-01-12";
  await write(
    2,
    { ...record, policy: { ...record.policy, purpose: "Checker audit", copies: [crypto.randomUUID()] } },
    pm,
  );
  expect(await allowed(3)).toBe(false);
  await expect(write(3, { action: "approve" })).rejects.toThrow();
  expect((await status()).fact).toEqual({ used: true });
  await write(3, { action: "dates", dates: { applicationEnd: "2027-04-01" } }, pm);
  expect(await allowed(4)).toBe(false);
  expect((await status()).fact).toEqual({ used: true });
  const deputy = await login("deputy");
  await q.insert(t.staffGrant).values({
    kind: "deputy_io",
    grantee: "deputy@example.test",
    appointed_by: "CEO",
    appointed_at: "2027-01-12T12:00:00.000Z",
    ends_at: "2027-01-13T12:00:00.000Z",
  });
  date = "2027-01-11";
  await expect(write(4, { action: "approve" }, deputy)).rejects.toThrow();
  date = "2027-01-12";
  expect(await staffWorkList(s, directory, deputy, calendar)).toEqual([]);
  await write(4, { action: "approve" }, deputy);
  await expect(write(5, { action: "dates", dates: { applicationEnd: "2027-05-01" } }, pm)).rejects.toThrow();
  expect((await status()).approvedOn).toBe(date);
  expect(await allowed(5)).toBe(true);
  await write(5, { action: "object" }, pm);
  expect((await work())[0]?.objection).toBe("pending");
  date = "2027-01-13";
  await expect(staffWorkList(s, directory, deputy, calendar)).rejects.toThrow();
  await expect(write(6, { action: "uphold" }, deputy)).rejects.toThrow();
  await write(6, { action: "uphold" });
  expect(await allowed(7)).toBe(false);
  await expect(write(7, record, pm)).rejects.toThrow();
  rule = "SR-1";
  date = "2027-03-18";
  expect(await allowed(9)).toBe(true);
  date = "2027-03-19";
  expect(await allowed(9)).toBe(false);
  expect((await status()).fact).toEqual({ used: true });
  expect(await work()).toEqual(await work());
  await expect(staffWorkList(s, directory, pm, calendar)).rejects.toThrow();
  const saWork = () => staffWorkList(s, directory, io, saCalendar(calendar.now));
  date = "2027-03-29";
  expect((await work())[0]?.expiry?.overdue).toBe(false);
  date = "2027-03-30";
  expect((await work())[0]?.expiry?.overdue).toBe(true);
  const expiryRows = (rows: Awaited<ReturnType<typeof saWork>>) =>
    rows
      .map(({ releaseId, rule, expiry }) => ({ releaseId, rule, expiry }))
      .sort((a, b) => a.rule.localeCompare(b.rule));
  // Observed Human Rights Day, Good Friday and Family Day leave only five working days.
  date = "2027-03-31";
  expect(expiryRows(await saWork())).toEqual([
    { releaseId, rule: "SR-1", expiry: { due: "2027-03-19", overdue: false } },
  ]);
  date = "2027-04-01";
  expect(expiryRows(await saWork())).toEqual([
    { releaseId, rule: "SR-1", expiry: { due: "2027-03-19", overdue: true } },
    { releaseId, rule: "SR-4", expiry: { due: "2027-04-01", overdue: false } },
  ]);
  date = "2027-03-30";
  await write(9, { action: "delete", copy: a });
  await expect(write(10, record, pm)).rejects.toThrow();
  await write(10, { action: "retain", reason: "Legal duty", until: "2027-03-31" });
  await expect(write(11, { action: "delete", copy: b })).rejects.toThrow();
  await expect(write(11, { action: "review" })).rejects.toThrow();
  date = "2027-03-31";
  expect((await work())[0]?.retention?.reviewDue).toBe(true);
  await write(11, { action: "review" });
  await write(12, { action: "delete", copy: b });
  expect(await work()).toEqual([]);
  expect((await status()).historical).toBe(true);
  expect(await allowed(13)).toBe(false);
  await expect(write(13, record, pm)).rejects.toThrow();
  const completed = (await q.select().from(t.staffRecord)).find((r) => r.rule === "SR-1")!;
  expect(completed.evidence).not.toMatch(/Baseline timing|Legal duty|example.test/);
  expect(completed.evidence).not.toContain(a);
  const audit = JSON.stringify(await q.select().from(t.event));
  expect(audit).toContain("staff.approve");
  expect(audit).not.toMatch(/4111111111111111|Baseline timing|Legal duty/);
  date = "2027-04-01";
  expect((await work())[0]?.rule).toBe("SR-4");
}
