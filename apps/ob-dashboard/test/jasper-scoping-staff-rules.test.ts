import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { writeStaffRecord } from "../../cli/src/staff-records.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { preparePackage } from "../../cli/test/package-snapshot-story.ts";
import { key } from "../../cli/test/staff-story.ts";
import { loadScoping } from "../src/server/jasper/scoping-facts.ts";
import { staffRuleMessage, writeStaffRule } from "../src/server/jasper/scoping-staff-rules.ts";

test("staff policies stay private, copies are numbered and missing audit evidence disables the form", async () => {
  const db = freshDb();
  try {
    const s = sqliteStoreFor(db);
    await setConfig(s, "jasper_signin_domain", "example.test");
    const { directory, personId, ownerId } = await preparePackage(s);
    const target = { initiative: key, release: "R1", workspace: "live", rule: "SR-4", revision: 0 } as const;
    for (const session of [null, { person: { personId, staff: true }, smoke: true }])
      expect((await writeStaffRule(s, session, { ...target, action: "unused" })).error).toContain("Sign in");
    const viewer = { person: { personId: ownerId, staff: true }, smoke: false };
    const restricted = await writeStaffRule(s, viewer, { ...target, action: "unused" });
    expect(restricted.error).toContain("This rule changed");
    expect(await writeStaffRule(s, viewer, { ...target, release: "R99", action: "unused" })).toEqual(restricted);
    const copies = [crypto.randomUUID(), crypto.randomUUID()];
    await writeStaffRecord(s, directory, { personId }, { ...target, action: "record", policy: {
      purpose: "Private policy", ground: "s11(1)(f)", reason: "Timing", readers: "Owners", notice: "Briefing",
      access: "Desk", correction: "Review", restriction: "Pause", copies,
    } });
    const read = (id: number) => loadScoping(s, key, "R1", id);
    const other = await read(ownerId);
    expect(other).not.toHaveProperty("staffRules");
    expect(JSON.stringify(other)).not.toContain("Private policy");
    const page = await read(personId);
    expect(JSON.stringify(page?.staffRules)).toContain("Private policy");
    expect(JSON.stringify(page?.staffRules)).not.toContain("@example.test");
    for (const id of copies) expect(JSON.stringify(page)).not.toContain(id);
    await s.q.delete(s.t.event);
    expect((await read(personId))?.staffRules).toEqual({ available: false });
    expect(await read(ownerId)).not.toHaveProperty("staffRules");
  } finally {
    db.close();
  }
});

test("only fixed messages reach the browser", () => {
  for (const [message, part] of [
    ["Invalid, restricted or stale staff record", "This rule changed, or you cannot do this step. Reload Scoping."],
    ["Stale staff rule", "This rule changed."], ["Invalid staff rule", "Check the staff rule"],
    ["Invalid policy", "500"], ["Restricted Scoping", "unfrozen"], ["Date already set", "only once"],
    ["Record policy first", "policy first"], ["Invalid end date", "after today in South Africa"],
    ["Decision role required", "Sign in"], ["not an active staff member", "Sign in"],
    ["held for private review", "Nothing was saved"], ["Looks like private", "Remove sensitive"],
  ] as const) {
    expect(staffRuleMessage(message)).toContain(part);
    expect(staffRuleMessage(message)).not.toContain("private");
  }
});
