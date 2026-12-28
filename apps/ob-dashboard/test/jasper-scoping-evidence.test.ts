import { expect, test } from "bun:test";
import { setConfig } from "../../cli/src/config.ts";
import { sqliteStoreFor } from "../../cli/src/db/store.ts";
import { createSigninSession } from "../../cli/src/jasper-signin.ts";
import { scopingResponse } from "../src/server/jasper/scoping.ts";
import { scopedGateView } from "../../cli/src/scoped-gate.ts";
import { freshDb } from "../../cli/test/helpers.ts";
import { evidenceFixture } from "../../cli/test/scoping-evidence-story.ts";
import { linkNotice } from "../../cli/test/scoping-plans-story.ts";
import { writeAssignment, writeConfirmation } from "../src/server/jasper/scoping-evidence.ts";
import { loadScoping, NOT_RECORDED } from "../src/server/jasper/scoping-facts.ts";

test("live evidence changes only recheck, leaving other releases and frozen checks alone", async () => {
  const db = freshDb();
  try {
    const s = sqliteStoreFor(db);
    await setConfig(s, "jasper_signin_domain", "example.test");
    const { target, assignment, link, releaseId, doc, personId, ownerId } = await evidenceFixture(s);
    const read = async (release = "R1") => (await loadScoping(s, target.initiative, release, personId))!;
    const other = await read("R2");
    expect((await read()).checks.find(c => c.id === "recheck")?.gaps).toContain(NOT_RECORDED);
    await link();
    const session = (personId: number) => ({ person: { personId, staff: true }, smoke: false });
    const frozen = await scopedGateView(s, releaseId);
    expect(frozen.checks.find(c => c.id === "recheck")?.state).toBe("not_recorded");
    for (const sub of ["jasper-smoke", "one", "two"])
      await createSigninSession(s, { google_sub: sub, name: "Sam", email: sub + "@example.test", hd: "example.test" }, sub);
    const dataFor = (who: number) => scopingResponse(s, session(who), { initiative: target.initiative, release: target.release });
    expect(await dataFor(ownerId)).not.toHaveProperty("owners");
    const pm = await dataFor(personId);
    if (!("owners" in pm)) throw new Error("Missing owner list");
    const owners = pm.owners;
    expect(owners).toHaveLength(4);
    expect(owners.filter(o => o.name.startsWith("Sam ("))).toHaveLength(2);
    expect(JSON.stringify(owners)).not.toContain("@");
    expect((await writeAssignment(s, { ...session(personId), smoke: true }, assignment)).error).toBeTruthy();
    expect((await writeAssignment(s, session(personId), assignment)).error).toBeNull();
    const before = await read();
    expect(before.checks.find(c => c.id === "recheck")?.gaps).toEqual(["C-1 needs confirmation for notice"]);
    const data = { ...target, expected: 1, seq: 0, inputs: before.evidence!.rows[0]!.inputs };
    expect((await writeConfirmation(s, session(personId), data)).error).toBeTruthy();
    expect((await writeConfirmation(s, session(ownerId), data)).error).toBeNull();
    const after = await read();
    expect(after.checks.find(c => c.id === "recheck")?.pass).toBe(true);
    expect(after.checks.filter(c => c.id !== "recheck")).toEqual(before.checks.filter(c => c.id !== "recheck"));
    await linkNotice(s, releaseId, doc, 3, "missing", "P-1");
    expect((await read()).checks.find(c => c.id === "recheck")?.gaps).toEqual(["P-1 needs confirmation for complete pack links"]);
    expect(await read("R2")).toEqual(other);
    expect(await scopedGateView(s, releaseId)).toEqual(frozen);
    await s.q.update(s.t.packRevision).set({ record: "{" });
    expect((await read()).checks.find(c => c.id === "recheck")?.gaps).toContain(NOT_RECORDED);
  } finally { db.close(); }
});
