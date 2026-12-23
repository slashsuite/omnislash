import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import {
  appointGrant,
  assignProjectRole,
  bootstrapCeo,
  endCompanyRole,
  endProjectRole,
  ioRouting,
  IO_DECISIONS,
  ROLE_DECISIONS,
  mayDecide,
  ownsWrite,
  resolveActor,
  revokeGrant,
  setCompanyRole,
  type StaffDecision,
  type StaffDirectory,
} from "../src/staff.ts";

export const at = "2026-12-02T09:00:00Z",
  ceo = "ceo@example.test",
  sponsor = "director@example.test",
  key = "PRJ-14";
const owner = "head@example.test",
  pm = "manager@example.test",
  io = "io@example.test",
  alt = "alternate@example.test",
  ops = "operations@example.test",
  cover = "cover@example.test";
const may = "2027-05-18T09:00:00Z",
  endsAt = "2027-05-20T09:00:00Z",
  releaseId = key + "/R1";
export async function initiative(s: Store, id: string, seq: number) {
  await s.q.insert(s.t.initiative).values({ key: id, seq, title: id, business: "Bonds", created_at: at });
  await s.q.insert(s.t.initiativeRelease).values({
    id: id + "/R1",
    initiative_key: id,
    seq: 1,
    stage: 1,
    state: "active",
    opened_at: at,
    stage_entered_at: at,
  });
}
export async function staffStory(s: Store) {
  const suspended = new Set<string>();
  const d: StaffDirectory = {
    employment: async (email) =>
      suspended.has(email) ? "suspended" : email.endsWith("@example.test") ? "active" : "unknown",
  };
  const actor = (email: string, decision?: StaffDecision, madeBy?: string, id = releaseId, time = may) =>
    resolveActor(
      s,
      d,
      { email },
      { releaseId: id, at: time, ...(decision ? { decision } : {}), ...(madeBy ? { madeBy } : {}) },
    );
  const assign = (by: string, role: Parameters<typeof assignProjectRole>[4], email: string) =>
    assignProjectRole(s, d, by, key, role, email, at);
  const appoint = (by: string, g: Parameters<typeof appointGrant>[3]) => appointGrant(s, d, by, g, may);
  expect(ROLE_DECISIONS.business_owner).toEqual(
    expect.arrayContaining(["agree_baseline", "assign_data_owner", "acceptance_result"]),
  );
  await initiative(s, key, 14);
  await bootstrapCeo(s, d, " CEO@example.test ", at);
  await expect(bootstrapCeo(s, d, alt, at)).rejects.toThrow("only once");
  await expect(endCompanyRole(s, d, ceo, "ceo", ceo, at)).rejects.toThrow("last CEO");
  for (const [role, email] of [
    ["steering_chair", ceo],
    ["pm", pm],
    ["pm", alt],
    ["io", io],
  ] as const)
    await setCompanyRole(s, d, ceo, role, email, at);
  await expect(setCompanyRole(s, d, pm, "io", pm, at)).rejects.toThrow("Only the CEO");
  await expect(assign(pm, "sponsor", pm)).rejects.toThrow("Only the ceo");
  await initiative(s, "PRJ-18", 18);
  await assignProjectRole(s, d, ceo, "PRJ-18", "sponsor", sponsor, at);
  const canAssignPm = async (email: string) => mayDecide((await actor(email, "assign_pm"))!, "assign_pm");
  expect(await canAssignPm(ceo)).toBe(true);
  await assign(ceo, "pm", pm);
  for (const by of [sponsor, ops, alt]) {
    expect(await canAssignPm(by)).toBe(false);
    await expect(assign(by, "pm", alt)).rejects.toThrow("sponsor or the ceo");
    await expect(endProjectRole(s, d, by, key, "pm", at)).rejects.toThrow("sponsor or the ceo");
  }
  await expect(assign(ceo, "pm", ops)).rejects.toThrow("company PM");
  suspended.add(alt);
  await expect(assign(ceo, "pm", alt)).rejects.toThrow("active employment");
  suspended.delete(alt);
  expect((await actor(pm))?.roles).toContain("pm");
  await assign(ceo, "pm", alt);
  expect((await actor(pm))?.roles).not.toContain("pm");
  expect((await actor(alt))?.roles).toContain("pm");
  await endProjectRole(s, d, ceo, key, "pm", at);
  expect((await actor(alt))?.roles).not.toContain("pm");
  const roles = s.t.projectRole;
  expect(await s.q.select().from(roles).where(eq(roles.role, "pm")).orderBy(roles.id)).toMatchObject([
    { email: pm, assigned_by: ceo, ended_by: ceo },
    { email: alt, assigned_by: ceo, ended_by: ceo },
  ]);
  const events = s.t.event;
  expect(await s.q.select().from(events).where(eq(events.type, "staff.project_role_ended"))).toMatchObject([
    { actor: ceo },
  ]);
  await assign(ceo, "sponsor", sponsor);
  expect(await canAssignPm(sponsor)).toBe(true);
  await assign(sponsor, "business_owner", owner);
  await expect(assign(owner, "pm", pm)).rejects.toThrow("Only the sponsor");
  await expect(assign(sponsor, "pm", ops)).rejects.toThrow("company PM");
  await assign(sponsor, "pm", pm);
  for (const role of ["process_owner", "data_owner"] as const) {
    await expect(assign(sponsor, role, ops)).rejects.toThrow("Only the business_owner");
    await assign(owner, role, role + "@example.test");
  }
  expect((await actor(alt))?.roles).not.toContain("pm");
  expect((await resolveActor(s, d, { email: pm }))?.roles).not.toContain("pm");
  const [person] = await s.q
    .insert(s.t.signinPerson)
    .values({ email: pm, name: "PM", google_sub: "sub", hd: "example.test", created_at: at, last_signin_at: at })
    .returning();
  expect(await resolveActor(s, d, { personId: person!.id }, { releaseId, at })).toMatchObject({
    email: pm,
    session: true,
    roles: ["pm"],
  });
  const deputyIo = { kind: "deputy_io", grantee: cover, endsAt } as const;
  await expect(appoint(io, { ...deputyIo, endsAt: may })).rejects.toThrow("end after");
  await appoint(io, deputyIo);
  for (const by of [cover, ceo, pm])
    await expect(appoint(by, { ...deputyIo, grantee: ops })).rejects.toThrow("Only the IO");
  expect((await actor(cover, "sign_popia_item"))?.roles).toContain("deputy_io");
  expect((await actor(cover, "sign_popia_item", cover))?.roles).not.toContain("deputy_io");
  expect(await ioRouting(s, d, may)).toEqual({ io: [io], deputyIo: [cover] });
  expect(await ioRouting(s, d, endsAt)).toEqual({ io: [io], deputyIo: [] });
  await initiative(s, "PRJ-19", 19);
  const insurance = "insurance@example.test",
    home = "PRJ-19/R1";
  await assignProjectRole(s, d, ceo, "PRJ-19", "sponsor", sponsor, at);
  await assignProjectRole(s, d, sponsor, "PRJ-19", "business_owner", insurance, at);
  const deputy = {
    kind: "deputy",
    role: "business_owner",
    grantee: ops,
    releaseId: home,
    decisions: ["agree_baseline"],
    endsAt,
  } as const;
  await expect(appoint(insurance, { ...deputy, grantee: pm, madeBy: { agree_baseline: pm } })).rejects.toThrow(
    "own item",
  );
  const grant = await appoint(insurance, deputy);
  expect(await actor(ops, "agree_baseline", pm, home)).toMatchObject({
    session: false,
    roles: ["business_owner", "project_deputy"],
    accountable: insurance,
    deputy: { grantId: grant.id, holder: insurance, role: "business_owner" },
  });
  expect((await actor(ops, "agree_baseline", ops, home))?.roles).toEqual([]);
  expect((await actor(ops, "agree_baseline"))?.roles).toEqual([]);
  for (const name of [
    ...IO_DECISIONS,
    "freeze",
    "ceo_start",
    "ceo_wait",
    "assign_data_owner",
    "appoint_tester",
  ] as const) {
    await expect(appoint(insurance, { ...deputy, decisions: [name] })).rejects.toThrow("cannot delegate " + name);
    expect((await actor(ops, name, pm, home))?.roles).toEqual([]);
  }
  for (const name of ["ceo_start", "ceo_wait"] as const) {
    expect((await actor(ceo, name))?.roles).toContain("steering_chair");
    expect((await actor(sponsor, name))?.roles).not.toContain("steering_chair");
  }
  await assignProjectRole(s, d, sponsor, "PRJ-19", "business_owner", alt, may);
  expect((await actor(ops, "agree_baseline", pm, home))?.roles).toEqual([]);
  const bonds = { ...deputy, releaseId };
  await expect(appoint(sponsor, bonds)).rejects.toThrow("absence reason");
  await appoint(sponsor, { ...bonds, absenceReason: "Leave" });
  await expect(appoint(owner, bonds)).rejects.toThrow("overlap");
  await endProjectRole(s, d, sponsor, key, "business_owner", may);
  await assignProjectRole(s, d, sponsor, key, "business_owner", owner, may);
  expect((await actor(ops, "agree_baseline"))?.roles).toEqual([]);
  await appoint(owner, bonds);
  await appoint(pm, { ...bonds, role: "pm", decisions: ["freeze"] } as const);
  expect((await actor(ops, "freeze"))?.roles).toContain("pm");
  await endCompanyRole(s, d, ceo, "pm", pm, may);
  for (const email of [pm, ops]) expect((await actor(email, "freeze"))?.roles).not.toContain("pm");
  suspended.add(cover);
  expect(await actor(cover)).toBeNull();
  expect((await ioRouting(s, d, may)).deputyIo).toEqual([]);
  await expect(assign(owner, "data_owner", cover)).rejects.toThrow("active employment");
  await expect(appoint(owner, { kind: "tester", releaseId, grantee: cover })).rejects.toThrow("active employment");
  await expect(appoint(cover, deputyIo)).rejects.toThrow("active employment");
  const tester = await appoint(owner, { kind: "tester", releaseId, grantee: ops });
  const read = (time: string) => actor(ops, undefined, undefined, releaseId, time);
  expect((await read("2027-05-18T09:59:00Z"))?.roles).toContain("tester");
  const ten = "2027-05-18T10:00:00Z";
  await expect(revokeGrant(s, d, pm, tester.id, "stop", ten)).rejects.toThrow("business owner");
  await revokeGrant(s, d, ops, tester.id, "stop", ten);
  expect((await read("2027-05-18T09:59:00Z"))?.roles).toContain("tester");
  expect((await read(ten))?.roles).not.toContain("tester");
  expect(await s.q.select().from(s.t.event).where(eq(s.t.event.type, "staff.grant_revoked"))).toHaveLength(1);
  for (const kind of ["tester", "pilot_user", "fallback_owner"] as const)
    await appoint(owner, { kind, releaseId, grantee: ops });
  expect((await read(ten))?.roles.sort()).toEqual(["fallback_owner", "pilot_user", "tester"]);
  await s.q.update(s.t.initiativeRelease).set({ state: "closed" }).where(eq(s.t.initiativeRelease.id, releaseId));
  expect((await actor(ops, "agree_baseline", pm, releaseId, ten))?.roles).toEqual([]);
  await setCompanyRole(s, d, ceo, "ceo", alt, ten);
  await endCompanyRole(s, d, alt, "ceo", ceo, ten);
  await expect(bootstrapCeo(s, d, ceo, ten)).rejects.toThrow("only once");
  for (const [write, role] of [
    ["discovery_budget", "sponsor"],
    ["consumer_commitment", "business_owner"],
    ["link_vendor_contract_evidence", "io"],
    ["fallback_rehearsal_evidence", "fallback_owner"],
    ["record_reconciliation", "pm"],
    ["sign_reconciliation", "business_owner"],
    ["inconclusive_extension", "sponsor"],
    ["change_request_funding", "sponsor"],
    ["acceptance_result", "business_owner"],
    ["acceptance_result", "tester"],
  ] as const) {
    expect(ownsWrite({ roles: [role] }, write)).toBe(true);
    expect(ownsWrite({ roles: ["ceo"] }, write)).toBe(false);
  }
}
