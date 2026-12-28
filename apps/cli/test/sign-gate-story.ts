import { createSigninSession } from "../src/jasper-signin.ts";
import { expect } from "bun:test";
import { and, eq } from "drizzle-orm";
import type { Store } from "../src/db/store.ts";
import { freezeRelease } from "../src/package-snapshot.ts";
import { lastRefusal, refusePlan } from "../src/scoped-gate.ts";
import { signAtGate, type GateRequest } from "../src/sign-gate.ts";
import { verifySignatures } from "../src/snapshot-signature.ts";
import { appointGrant, assignProjectRole, endCompanyRole, setCompanyRole, setProjectSolo } from "../src/staff.ts";
import { freezeFixture } from "./freeze-release-story.ts";
import { ceo } from "./staff-story.ts";

const directory = { employment: async () => "active" as const };
const keyring = { active: "sample", keys: new Map([["sample", "synthetic signing material"]]) };
const deps = { directory, keyring };

export async function soloFixture(s: Store, f: Awaited<ReturnType<typeof freezeFixture>>) {
  const key = f.target.initiative, email = f.owner.email;
  const chief = { personId: await createSigninSession(s, { google_sub: ceo, email: ceo, name: "Chief", hd: "example.test" }, crypto.randomUUID()) };
  await setCompanyRole(s, directory, ceo, "pm", email);
  await setCompanyRole(s, directory, ceo, "io", email);
  await assignProjectRole(s, directory, ceo, key, "sponsor", email);
  await assignProjectRole(s, directory, ceo, key, "pm", email);
  for (const role of ["process_owner", "data_owner"] as const)
    await assignProjectRole(s, directory, email, key, role, email);
  const change = (enabled: boolean, db = s) => setProjectSolo(db, directory, chief, key, enabled ? email : undefined, "Rehearsal");
  await change(true);
  return change;
}

export async function signingFixture(s: Store, workspace: "live" | "test" = "test", seeded = false) {
  const f = await freezeFixture(s, workspace, seeded);
  await f.confirm();
  const freeze = (latest: number) => freezeRelease(s, directory, f.pm.personId, { ...f.target, latest });
  const snapshot = await freeze(0);
  const proof = async () => (await verifySignatures(s, f.id, keyring))!;
  const request: GateRequest = { releaseId: f.id, workspace, snapshotId: snapshot.id,
    expectedVersion: (await proof()).version, decision: "plan_signed" };
  async function readNotice() {
    const { rows } = await proof();
    const first = rows.plan_signed.state === "signed" ? rows.plan_signed : rows.sign_pack_v2;
    if (first.state !== "signed") throw new Error("No verified first signature");
    request.soloConfirmation = first.confirmation;
  }
  const owner = (db = s) => signAtGate(db, deps, f.owner, request);
  const pack = (who = f.io, db = s) => signAtGate(db, deps, who, { ...request, decision: "sign_pack_v2" });
  const refuse = (reason: string, db = s) => refusePlan(db, deps, f.io, { ...request, reason });
  const stage = async () => (await s.q.query.initiativeRelease.findFirst({ where: (r, { eq }) => eq(r.id, f.id) }))!.stage;
  const audit = async () => (await s.q.select().from(s.t.event).where(eq(s.t.event.type, "jasper.write")).orderBy(s.t.event.id))
    .map(e => JSON.parse(e.payload!)).filter(e => e.target === "snapshot:" + request.snapshotId && e.write !== "snapshot.freeze");
  return { f, request, proof, readNotice, owner, pack, refuse, stage, audit, freeze, deps };
}

export async function signGateStory(s: Store, rival?: Store) {
  const { f, request, proof, owner, pack, refuse, stage, audit, freeze } = await signingFixture(s);
  const { snapshotItem: i, snapshotSignature: t, signinPerson: person, initiativeRelease: r } = s.t;
  const deny = async (run: Promise<unknown>, count = 0, expectedStage = 4) => {
    await expect(run).rejects.toThrow();
    expect(await stage()).toBe(expectedStage);
    expect(await audit()).toHaveLength(count);
    expect(await s.q.select().from(t).where(eq(t.snapshot_id, request.snapshotId))).toHaveLength(count);
  };
  await deny(signAtGate(s, { directory, keyring: null }, f.owner, request));
  await deny(signAtGate(s, deps, f.viewer, request));
  await deny(pack(f.owner));
  await appointGrant(s, directory, f.owner.email, { kind: "deputy", grantee: f.viewer.email, releaseId: f.id,
    role: "business_owner", decisions: ["plan_signed"], endsAt: "2099-01-01T00:00:00Z" });
  await deny(signAtGate(s, deps, f.viewer, request));
  await deny(signAtGate(s, deps, f.owner, { ...request, workspace: "live" }));
  await deny(signAtGate(s, deps, f.owner, { ...request, expectedVersion: "old" }));
  await s.q.update(person).set({ google_sub: "jasper-smoke" }).where(eq(person.id, f.owner.personId));
  await deny(owner());
  await s.q.update(person).set({ google_sub: f.owner.email }).where(eq(person.id, f.owner.personId));
  await s.q.update(r).set({ state: "paused" }).where(eq(r.id, f.id));
  await deny(owner(), 0);
  await s.q.update(r).set({ state: "active" }).where(eq(r.id, f.id));
  const rows = await s.q.select().from(i).where(eq(i.snapshot_id, request.snapshotId));
  for (const key of ["check-1", "check-8", "SR-1", "SR-4", "missing", "all"]) {
    const damaged = rows.filter(row => key === "all" ? row.source === "check" : row.key === (key === "missing" ? "check-2" : key));
    for (const row of damaged) {
      const match = and(eq(i.snapshot_id, row.snapshot_id), eq(i.key, row.key), eq(i.source, row.source));
      await s.q.delete(i).where(match);
      if (key !== "missing" && key !== "all")
        await s.q.insert(i).values({ ...row, content: key === "check-1" ? JSON.stringify({ ...JSON.parse(row.content), pass: false }) : "{}" });
    }
    await deny(signAtGate(s, deps, f.owner, { ...request, expectedVersion: (await proof()).version }));
    for (const row of damaged) {
      await s.q.delete(i).where(and(eq(i.snapshot_id, row.snapshot_id), eq(i.key, row.key), eq(i.source, row.source)));
      await s.q.insert(i).values(row);
    }
  }
  expect((await owner()).approved).toBeFalse();
  expect(await stage()).toBe(4);
  await deny(owner(), 1);
  const [first] = await s.q.select().from(t);
  for (const patch of [{ hmac: "0".repeat(64) }, { key_id: "unknown" }, { record_version: "old" }]) {
    await s.q.update(t).set(patch);
    expect((await proof()).rows.plan_signed.state).toBe("unverified");
    await deny(pack(), 1);
    await s.q.update(t).set(first!);
  }
  // Fail the release update inside the real transaction, after the signature insert.
  const broken: Store = { ...s, txn: (name, body) => s.txn(name, tx => body({ ...tx, q: new Proxy(tx.q, {
    get(target, prop) {
      if (prop === "update") return () => { throw new Error("Stage update failed"); };
      return Reflect.get(target, prop);
    },
  }) })) };
  await expect(pack(f.io, broken)).rejects.toThrow("Stage update failed");
  expect((await proof()).rows.sign_pack_v2.state).toBe("none");
  await deny(refuse(" "), 1);
  await refuse("Check dates");
  expect(await stage()).toBe(3);
  expect((await lastRefusal(s, f.id))?.reason).toBe("Check dates");
  await f.edit();
  await f.confirm();
  const next = await freeze(1);
  expect(await lastRefusal(s, f.id)).toBeUndefined();
  await deny(owner(), 1);
  request.snapshotId = next.id;
  request.expectedVersion = (await proof()).version;
  expect((await pack()).approved).toBeFalse();
  expect(await stage()).toBe(4);
  expect((await owner()).approved).toBeTrue();
  expect(await stage()).toBe(5);
  expect(await audit()).toHaveLength(2);
  expect(await s.q.select().from(t)).toHaveLength(3);

  const independent = await signingFixture(s, "live", true);
  const a = independent.f;
  await setCompanyRole(s, directory, ceo, "io", a.owner.email);
  await independent.owner();
  await expect(independent.pack(a.owner)).rejects.toThrow("different person");
  await s.q.update(person).set({ email: " " + a.owner.email.toUpperCase() }).where(eq(person.id, a.io.personId));
  await expect(independent.pack()).rejects.toThrow("different person");
  await s.q.update(person).set({ email: a.io.email }).where(eq(person.id, a.io.personId));
  expect(await independent.stage()).toBe(4);
  expect(await independent.audit()).toHaveLength(1);
  await appointGrant(s, directory, a.io.email, { kind: "deputy_io", grantee: a.viewer.email, endsAt: "2099-01-01T00:00:00Z" });
  expect((await independent.pack(a.viewer)).approved).toBeTrue();
  expect(await independent.stage()).toBe(5);
  expect((await independent.audit()).map(e => e.solo)).toEqual([undefined, undefined]);

  for (const reverse of [false, true]) {
    const gate = await signingFixture(s, reverse ? "live" : "test", true);
    const { owner: actor, target, io } = gate.f;
    const toggle = await soloFixture(s, gate.f);
    const packageSign = () => gate.owner(), ioSign = () => gate.pack(actor);
    const finish = reverse ? packageSign : ioSign;
    await (reverse ? ioSign : packageSign)();
    // Both tabs loaded the unsigned snapshot. The second has never seen the Solo notice.
    await expect(finish()).rejects.toThrow("Reload the gate");
    expect(await gate.stage()).toBe(4);
    expect(await gate.audit()).toHaveLength(1);
    expect((await gate.proof()).rows[reverse ? "plan_signed" : "sign_pack_v2"].state).toBe("none");
    gate.request.soloConfirmation = "fabricated";
    await expect(finish()).rejects.toThrow("Reload the gate");
    await gate.readNotice();
    await toggle(false);
    await expect(finish()).rejects.toThrow("different person");
    await toggle(true);
    await endCompanyRole(s, directory, ceo, "io", actor.email);
    await appointGrant(s, directory, io.email, { kind: "deputy_io", grantee: actor.email, endsAt: "2099-01-01T00:00:00Z" });
    await expect(finish()).rejects.toThrow("different person");
    await setCompanyRole(s, directory, ceo, "io", actor.email);
    const solo = s.t.projectSolo;
    await s.q.update(solo).set({ person: io.email }).where(eq(solo.initiative_key, target.initiative));
    await expect(finish()).rejects.toThrow("different person");
    await s.q.update(solo).set({ person: actor.email }).where(eq(solo.initiative_key, target.initiative));
    await assignProjectRole(s, directory, actor.email, target.initiative, "business_owner", io.email);
    await expect(finish()).rejects.toThrow();
    await assignProjectRole(s, directory, actor.email, target.initiative, "business_owner", actor.email);
    await toggle(true);
    expect(await gate.stage()).toBe(4);
    expect(await gate.audit()).toHaveLength(1);
    expect((await finish()).approved).toBeTrue();
    expect(await gate.stage()).toBe(5);
    expect((await gate.audit()).map(e => e.solo)).toEqual([undefined, true]);
  }
  if (!rival) return;
  const revoke = await signingFixture(s, "test", true);
  const disable = await soloFixture(s, revoke.f);
  await revoke.owner();
  await revoke.readNotice();
  const [completion, removal] = await Promise.allSettled([revoke.pack(revoke.f.owner), disable(false, rival)]);
  expect(removal.status).toBe("fulfilled");
  expect(await revoke.stage()).toBe(completion.status === "fulfilled" ? 5 : 4);
  expect(await revoke.audit()).toHaveLength(completion.status === "fulfilled" ? 2 : 1);
  const both = await signingFixture(s, "test", true);
  const results = await Promise.all([both.owner(), both.pack(both.f.io, rival)]);
  expect(results.filter(result => result.approved)).toHaveLength(1);
  expect(await both.stage()).toBe(5);
  const race = await signingFixture(s, "test", true);
  await race.owner();
  const decisions = await Promise.allSettled([race.pack(), race.refuse("Review again", rival)]);
  expect(decisions.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(await race.stage()).toBe(decisions[0].status === "fulfilled" ? 5 : 3);
  expect(await race.audit()).toHaveLength(decisions[0].status === "fulfilled" ? 2 : 1);
}
