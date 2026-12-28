import { expect } from "bun:test";
import type { Store } from "../src/db/store.ts";
import { docCreate } from "../src/commands/doc.ts";
import { registerTestProject } from "./helpers.ts";
import { POPIA, type Actor, openChecklist, markDiscovery, recordItem, signItem, reopenItems, popiaAllows, popiaCheck6 } from "../src/popia.ts";

export async function popiaStory(s: Store) {
  const rel = { initiative: "PRJ-14", release: "R1" };
  const pm: Actor = { email: "pm@example.org", roles: ["pm"], session: true };
  const io: Actor = { email: "io@example.org", roles: ["io"], session: true };
  const deputy: Actor = { email: "deputy@example.org", roles: ["deputy_io"], session: true };
  const intake = "2026-12-03", scope = "2027-01-08", drill = "2027-01-11";
  const all = Array.from({ length: 14 }, (_, i) => "POP-" + (i + 1));
  expect(Object.keys(POPIA)).toEqual(all);
  // The story leaves the sample and data map's discovery items unspecified.
  const discovery = ["POP-2", "POP-3", "POP-6"];
  const cleared = { decision: "cleared" } as const;
  const na = { decision: "not_applicable" } as const;
  const allowed = { allowed: true, blocking: [] };
  const blocked = (why: Awaited<ReturnType<typeof popiaAllows>>["blocking"][number]["why"], ...items: (string | null)[]) => ({ allowed: false, blocking: items.map(popId => ({ popId, why })) });
  const rows = () => s.q.select().from(s.t.popiaItem);
  const history = () => s.q.select().from(s.t.popiaHistory);
  await registerTestProject(s, { name: "personal", kind: "home" });
  const doc = async (title: string) => (await docCreate(s, { title, project: "personal", body: title })).id;
  const record = { applicable: true, evidence: [await doc("Data map")] };
  const refuse = async (call: Promise<void>, message: string) => {
    await expect(call).rejects.toThrow(message);
  };
  expect(await popiaAllows(s, rel, "discovery")).toEqual(blocked("no_checklist", null));
  await refuse(openChecklist(s, { ...rel, initiative: "prj-14" }, pm), "Invalid initiative");
  await refuse(openChecklist(s, { ...rel, release: "1" }, pm), "Invalid release");
  await refuse(openChecklist(s, rel, io), "Requires pm");
  await openChecklist(s, rel, pm, intake);
  await refuse(openChecklist(s, rel, pm), "already open");
  expect(await popiaCheck6(s, rel)).toEqual(blocked("pending", ...all));
  expect(await popiaAllows(s, rel, "discovery")).toEqual(blocked("not_marked", null));
  expect((await rows()).every(r => r.revision === 1 && r.applicable === null)).toBe(true);
  await refuse(markDiscovery(s, rel, discovery, io), "Requires pm");
  await refuse(markDiscovery(s, rel, ["POP-15"], pm), "Unknown POPIA item POP-15");
  await refuse(recordItem(s, rel, "POP-15", record, pm, 1), "Unknown POPIA item POP-15");
  await refuse(signItem(s, rel, "POP-15", cleared, io, 1), "Unknown POPIA item POP-15");
  await refuse(reopenItems(s, rel, { "POP-15": 1 }, "Change", pm), "Unknown POPIA item POP-15");
  const old = Object.fromEntries(all.map(id => [id, 1]));
  await markDiscovery(s, rel, discovery, pm, intake);
  const before = await rows();
  await refuse(markDiscovery(s, rel, ["POP-1"], pm, intake, old), "changed since");
  expect(await rows()).toEqual(before);
  await markDiscovery(s, rel, discovery, pm, intake);
  await refuse(recordItem(s, rel, "POP-2", record, io, 2), "Requires pm");
  await refuse(signItem(s, rel, "POP-2", cleared, io, 2), "PM record required");
  await refuse(recordItem(s, rel, "POP-2", { applicable: true }, pm, 2), "requires evidence");
  await refuse(recordItem(s, rel, "POP-2", { applicable: false, reason: " " }, pm, 2), "requires a reason");
  await refuse(recordItem(s, rel, "POP-2", { applicable: true, evidence: ["999999"] }, pm, 2), "Unknown evidence item 999999");
  for (const id of discovery) await recordItem(s, rel, id, record, pm, 2, intake);
  await refuse(recordItem(s, rel, "POP-2", record, pm, 2), "changed since you read it");
  expect(await popiaAllows(s, rel, "discovery")).toEqual(blocked("pending", ...discovery));
  await refuse(signItem(s, rel, "POP-2", cleared, { ...io, session: false }, 3), "requires a session");
  for (const roles of [["pm"], ["project_deputy"]] as Actor["roles"][])
    await refuse(signItem(s, rel, "POP-2", cleared, { ...pm, roles }, 3), "Requires io or deputy_io");
  await refuse(signItem(s, rel, "POP-2", cleared, { ...pm, roles: ["pm", "deputy_io"] }, 3), "own record");
  await refuse(signItem(s, rel, "POP-2", na, io, 3), "disagrees");
  await refuse(signItem(s, rel, "POP-2", cleared, io, 2), "changed since you read it");
  await refuse(signItem(s, rel, "POP-2", { ...cleared, exceptionEvidence: record.evidence }, io, 3), "requires an exception");
  await refuse(signItem(s, rel, "POP-2", { ...cleared, exception: true }, io, 3), "Exception requires evidence");
  await refuse(signItem(s, rel, "POP-2", { ...cleared, exception: true, exceptionEvidence: ["999999"] }, io, 3), "999999");
  for (const id of discovery) await signItem(s, rel, id, cleared, io, 3, intake);
  await refuse(markDiscovery(s, rel, ["POP-1"], pm), "reopen it first");
  expect(await popiaAllows(s, rel, "discovery")).toEqual(allowed);
  const remaining = all.filter(id => !discovery.includes(id));
  expect(await popiaAllows(s, rel, "real")).toEqual(blocked("pending", ...remaining));

  for (const id of remaining) {
    const children = id === "POP-13";
    await recordItem(s, rel, id, children ? { applicable: false, reason: "Adult staff only" } : record, pm, 1, scope);
    if (children) {
      await refuse(signItem(s, rel, id, cleared, io, 2), "disagrees");
      await refuse(signItem(s, rel, id, { ...na, exception: true, exceptionEvidence: record.evidence }, io, 2), "requires cleared");
    }
    await signItem(s, rel, id, children ? na : cleared, id === "POP-1" ? deputy : io, 2, scope);
  }
  expect((await rows()).find(r => r.pop_id === "POP-1")?.decided_role).toBe("deputy_io");
  await refuse(markDiscovery(s, rel, [...discovery, "POP-1"], pm), "reopen it first");
  const amended = { applicable: true, evidence: [...record.evidence, await doc("Drill report")] };
  await refuse(recordItem(s, rel, "POP-12", amended, pm, 3), "reopen it first");
  await reopenItems(s, rel, { "POP-12": 3 }, "Add drill report", io, drill);
  await recordItem(s, rel, "POP-12", amended, pm, 4, drill);
  await signItem(s, rel, "POP-12", cleared, io, 5, drill);
  expect(await popiaAllows(s, rel, "real")).toEqual(allowed);
  expect(await popiaCheck6(s, rel)).toEqual(allowed);

  const projectDeputy: Actor = { ...pm, roles: ["project_deputy"] };
  await refuse(reopenItems(s, rel, { "POP-3": 4 }, "Change", projectDeputy), "Requires pm or io or deputy_io");
  await refuse(reopenItems(s, rel, { "POP-3": 4, "POP-2": 3 }, "Change", pm), "changed since you read it");
  expect(await popiaCheck6(s, rel)).toEqual(allowed);
  await reopenItems(s, rel, { "POP-11": 3 }, "Transfer changed", pm, drill);
  await signItem(s, rel, "POP-11", { decision: "adverse" }, io, 4, drill);
  await refuse(signItem(s, rel, "POP-11", cleared, io, 5), "reopen it first");
  expect(await popiaCheck6(s, rel)).toEqual(blocked("adverse", "POP-11"));
  expect(await popiaAllows(s, rel, "discovery")).toEqual(allowed);
  await reopenItems(s, rel, { "POP-11": 5 }, "Exception documented", { ...deputy, session: false }, drill);
  await signItem(s, rel, "POP-11", { ...cleared, exception: true, exceptionEvidence: record.evidence },
    { ...io, roles: ["deputy_io", "io"] }, 6, drill);
  expect((await rows()).find(r => r.pop_id === "POP-11")).toMatchObject({ decided_role: "io", exception: 1 });
  await reopenItems(s, rel, { "POP-3": 4 }, "Retention changed", io, drill);
  for (const use of ["real", "discovery"] as const)
    expect(await popiaAllows(s, rel, use)).toEqual(blocked("reopened", "POP-3"));

  const log = await history();
  expect((await rows()).find(r => r.pop_id === "POP-12")?.evidence).toBe(JSON.stringify(amended.evidence));
  expect((await rows()).find(r => r.pop_id === "POP-3")).toMatchObject({
    decision: null, decided_by: null, decided_at: null, decided_role: null, reopened_reason: "Retention changed",
    evidence: JSON.stringify(record.evidence), recorded_by: pm.email,
  });
  expect(log).toHaveLength(14 + 3 + 28 + 3 + 4 + 1);
  for (const row of await rows()) {
    const entries = log.filter(e => e.pop_id === row.pop_id).sort((a,b) => JSON.parse(a.payload).revision - JSON.parse(b.payload).revision);
    expect(entries).toHaveLength(row.revision);
    const actions = ["open", ...(discovery.includes(row.pop_id) ? ["mark"] : []), "record", "sign"];
    if (row.pop_id === "POP-12") actions.push("reopen", "record", "sign");
    if (row.pop_id === "POP-11") actions.push("reopen", "sign", "reopen", "sign");
    if (row.pop_id === "POP-3") actions.push("reopen");
    expect(entries.map(e => e.action)).toEqual(actions);
    entries.forEach((e, i) => {
      const signer = row.pop_id === "POP-1" ? deputy : io;
      const reopener = row.pop_id === "POP-11" ? (i === 3 ? pm : deputy) : io;
      const actor = e.action === "sign" ? signer : e.action === "reopen" ? reopener : pm;
      const at = i === 0 || (discovery.includes(row.pop_id) && i < 4) ? intake : i < 3 ? scope : drill;
      expect(e).toMatchObject({ ...rel, actor: actor.email, actor_role: actor.roles[0], at });
      expect(JSON.parse(e.payload).revision).toBe(i + 1);
    });
  }

  // A processing change invalidates an outstanding review even before the IO signs.
  const next = { ...rel, release: "R2" };
  await openChecklist(s, next, pm, drill);
  await recordItem(s, next, "POP-1", record, pm, 1, drill);
  await refuse(reopenItems(s, next, {}, "Change", pm), "Select items to reopen");
  await reopenItems(s, next, { "POP-1": 2 }, "Processing changed", pm, drill);
  await refuse(signItem(s, next, "POP-1", cleared, io, 2), "changed since you read it");
  expect((await popiaCheck6(s, next)).blocking[0]).toEqual({ popId: "POP-1", why: "reopened" });
  expect(await popiaCheck6(s, rel)).toEqual(blocked("reopened", "POP-3"));
}
