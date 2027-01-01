import { expect } from "bun:test";
import { eq } from "drizzle-orm";
import { signatureCheck, type ReleaseFacts } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "../src/db/store.ts";
import { moveRelease } from "../src/releases.ts";
import { refusePlan } from "../src/scoped-gate.ts";
import { sign, signedFor, type SigningKeys } from "../src/snapshot-signature.ts";
import { appointGrant, endCompanyRole, setCompanyRole } from "../src/staff.ts";
import { preparePackage } from "./package-snapshot-story.ts";
import { ceo } from "./staff-story.ts";

export async function signatureStory(s: Store, rival?: Store) {
  const { directory, releaseId, ownerId, personId, freeze, events, id } = await preparePackage(s);
  const owner = "owner@example.test", manager = "manager@example.test";
  const keyring = { active: "first", keys: new Map([["first", "synthetic first key"]]) };
  const retained = { active: "next", keys: new Map([...keyring.keys, ["next", "synthetic next key"] as const]) };
  const facts = (keys: SigningKeys | null = keyring) => signedFor(s, releaseId, keys);
  const passes = async (keys: SigningKeys | null = keyring) => signatureCheck(await facts(keys) as ReleaseFacts)[0]!.pass;
  const { snapshotSignature: t, initiative: i } = s.t;
  const history = () => s.q.select().from(t);
  await freeze();
  const request = { releaseId, workspace: "live", snapshotId: id, expectedVersion: "", decision: "plan_signed" } as const;
  const save = (patch: Partial<Parameters<typeof sign>[3]> = {}, who = ownerId, keys: SigningKeys | null = keyring, db = s) =>
    sign(db, { directory, keyring: keys }, { personId: who }, { ...request, expectedVersion, ...patch });
  let expectedVersion = "";
  await expect(save()).rejects.toThrow("Scoped");
  const scoped = () => moveRelease(s, releaseId, { fromStage: 3, toStage: 4 });
  await scoped();
  expectedVersion = (await facts()).version!;
  const pack = { decision: "sign_pack_v2" } as const;
  await expect(save(pack)).rejects.toThrow("Decision role");
  await expect(save({ workspace: "test" })).rejects.toThrow("workspace");
  await expect(save({ expectedVersion: "old" })).rejects.toThrow("version");
  await expect(save({}, ownerId, null)).rejects.toThrow("signing key jasper-signing-key is not set");
  await s.q.update(i).set({ smoke_run_id: "fixture" });
  await expect(save()).rejects.toThrow("Scoped");
  await s.q.update(i).set({ smoke_run_id: null });
  const endsAt = "2099-01-01T00:00:00Z";
  await appointGrant(s, directory, owner, {
    kind: "deputy", role: "business_owner", grantee: manager, releaseId, decisions: ["plan_signed"], endsAt,
  });
  await expect(save({}, personId)).rejects.toThrow("Signature authority");
  await setCompanyRole(s, directory, ceo, "io", manager);
  await expect(save({}, personId)).rejects.toThrow("Signature authority");
  await setCompanyRole(s, directory, ceo, "io", owner);
  expect(await history()).toHaveLength(0);
  expect(await events()).toHaveLength(1);
  if (rival) {
    const results = await Promise.allSettled([save(), save({}, ownerId, keyring, rival)]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")?.reason.message).toContain("already signed");
  } else await save();
  await expect(save()).rejects.toThrow("already signed");
  expect(await facts()).toEqual({ snapshot: id, version: expectedVersion, packageSignedFor: id });
  expect(await passes()).toBe(false);
  await endCompanyRole(s, directory, ceo, "io", owner);
  await expect(save(pack)).rejects.toThrow("Decision role");
  expect(await history()).toHaveLength(1);
  await setCompanyRole(s, directory, ceo, "io", owner);
  await save(pack, ownerId, retained);
  expect(await passes(retained)).toBe(true);
  expect(await passes()).toBe(false);
  expect(await facts(null)).toEqual({ snapshot: id, version: expectedVersion, error: "cannot verify: signing key not set" });
  expect(await passes(null)).toBe(false);
  const writes = await events();
  expect(writes.map(({ source, actor, payload }) => {
    const { write, target, person_id } = JSON.parse(payload!);
    return { source, actor, write, target, person_id };
  })).toEqual([
    { source: "jasper", actor: "person:" + personId, write: "snapshot.freeze", target: "release:" + releaseId, person_id: personId },
    { source: "jasper", actor: "person:" + ownerId, write: "snapshot.plan_signed", target: "snapshot:" + id, person_id: ownerId },
    { source: "jasper", actor: "person:" + ownerId, write: "snapshot.sign_pack_v2", target: "snapshot:" + id, person_id: ownerId },
  ]);
  const originals = await history();
  expect(originals.toSorted((a, b) => a.decision.localeCompare(b.decision)).map(r => [r.decision, r.person_id])).toEqual([
    ["plan_signed", ownerId],
    ["sign_pack_v2", ownerId],
  ]);
  await refusePlan(s, { directory }, { personId: ownerId }, { releaseId, snapshotId: id, reason: "Revise scope" });
  expect(await passes(retained)).toBe(false);
  const next = await freeze();
  await scoped();
  await expect(save()).rejects.toThrow("newest");
  expect(await history()).toEqual(originals);
  expect(await passes(retained)).toBe(false);
  await appointGrant(s, directory, manager, { kind: "deputy_io", grantee: owner, endsAt });
  await endCompanyRole(s, directory, ceo, "io", owner);
  await save({ ...pack, snapshotId: next.id });
  expect(await facts()).toEqual({ snapshot: next.id, version: expectedVersion, packSignedFor: next.id });
  await save({ snapshotId: next.id });
  expect(await passes()).toBe(true);
  const items = s.t.snapshotItem;
  await s.q.update(items).set({ revision: 99 }).where(eq(items.snapshot_id, next.id));
  expect(await passes()).toBe(false);
  await s.q.update(items).set({ revision: 1 }).where(eq(items.snapshot_id, next.id));
  expect(await passes()).toBe(true);
  await s.q.update(t).set({ person_id: personId }).where(eq(t.snapshot_id, next.id));
  expect(await passes()).toBe(false);
  await s.q.update(t).set({ person_id: ownerId, hmac: "bad" }).where(eq(t.snapshot_id, next.id));
  expect(await passes()).toBe(false);
}
