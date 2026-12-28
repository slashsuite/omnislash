import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { nowIso } from "./db.ts";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { smokeSubject } from "./jasper-signin.ts";
import { jasperWrite, type WriteStamp, type WriteCaller } from "./jasper-write.ts";
import { lockIntakeRows, releaseWorkspace } from "./release-intake.ts";
import { lockStaff, mayDecide, resolveActor, type StaffDirectory } from "./staff.ts";

type Signature = Store["t"]["snapshotSignature"]["$inferSelect"];
export type SigningKeys = { active: string; keys: ReadonlyMap<string, string> };
export type SignatureRequest = {
  releaseId: string;
  workspace: "live" | "test";
  snapshotId: string;
  expectedVersion: string;
  decision: Signature["decision"];
};

async function newest(s: Store, releaseId: string) {
  const { packageSnapshot: p, snapshotItem: i } = s.t;
  const [row] = await s.q.select().from(p).where(eq(p.release_id, releaseId)).orderBy(desc(p.n)).limit(1);
  if (!row) return;
  if (row.id !== `${releaseId}/S-${row.n}` || !row.doc_item_id || !Number.isSafeInteger(row.doc_version) || row.doc_version < 1)
    throw new AppError("Invalid frozen package");
  const items = await s.q.select().from(i).where(eq(i.snapshot_id, row.id));
  // Sort encoded tuples by code unit, independent of database collation. Bind the
  // frozen bytes too so a content edit without a revision bump invalidates proof.
  const tuples = items.map(item => {
    if (!item.source || !item.key || !Number.isSafeInteger(item.revision) || item.revision < 1)
      throw new AppError("Invalid frozen item");
    return JSON.stringify([item.source, item.key, item.revision, item.item_id, item.content]);
  }).sort();
  const version = createHash("sha256").update(JSON.stringify([row.doc_item_id, row.doc_version, tuples])).digest("hex");
  return { snapshot: row.id, version };
}

function mac(row: Omit<Signature, "hmac">, key: string) {
  return createHmac("sha256", key).update(JSON.stringify([
    row.snapshot_id, row.record_version, row.person_id, row.decision, row.signed_at, row.key_id,
  ])).digest();
}

export function signingKey(deps: { keyring: SigningKeys | null }, decision: SignatureRequest["decision"]) {
  if (decision !== "plan_signed" && decision !== "sign_pack_v2") throw new AppError("Invalid signature decision");
  const key_id = deps.keyring?.active;
  const key = key_id && deps.keyring?.keys.get(key_id);
  if (!key_id || !key?.trim())
    throw new AppError("signing key jasper-signing-key is not set; the owner sets it with ob secret set jasper-signing-key on the server");

  return { key_id, key };
}

export async function sign(db: Store, deps: { directory: StaffDirectory; keyring: SigningKeys | null },
  caller: WriteCaller, request: SignatureRequest) {
  const { releaseId, snapshotId, decision } = request;
  signingKey(deps, decision);
  return jasperWrite(db, deps, caller, {
    name: "snapshot." + decision, target: "snapshot:" + snapshotId, texts: {}, releaseId, decision,
  }, async (s, stamp) => {
    const { signed_at } = await saveSignature(s, stamp, deps, request);
    return { signed_at };
  });
}

export async function saveSignature(s: Store, stamp: WriteStamp, deps: { directory: StaffDirectory; keyring: SigningKeys | null },
  { releaseId, workspace, snapshotId, expectedVersion, decision }: SignatureRequest) {
  const { key_id, key } = signingKey(deps, decision);
  const { initiativeRelease: r, initiative: i, snapshotSignature: t } = s.t;
  await lockStaff(s);
  const [release] = await lockIntakeRows(s, s.q.select({ initiative: i.key, seq: r.seq }).from(r)
    .innerJoin(i, eq(i.key, r.initiative_key))
    .where(and(eq(r.id, releaseId), eq(r.stage, 4), eq(r.state, "active"), isNull(i.smoke_run_id))));
  if (!release || !workspace || await releaseWorkspace(s, release.initiative, "R" + release.seq) !== workspace)
    throw new AppError("Expected an active Scoped release in this workspace");
  const current = await newest(s, releaseId);
  if (!current || current.snapshot !== snapshotId || current.version !== expectedVersion)
    throw new AppError("Expected the newest snapshot and version");

  const person_id = stamp.personId!;
  const p = s.t.signinPerson;
  await lockIntakeRows(s, s.q.select().from(p).where(eq(p.id, person_id)), "share");
  // Omit decision context to exclude delegated project roles.
  const actor = await resolveActor(s, deps.directory, { personId: person_id }, { releaseId });
  if (!actor || await smokeSubject(s, person_id) ||
    (decision === "plan_signed" ? !actor.roles.includes("business_owner") : !mayDecide(actor, decision)))
    throw new AppError("Signature authority required");
  stamp.accountable = actor.email;
  const row = { snapshot_id: snapshotId, decision, person_id, signed_at: nowIso(), key_id, record_version: current.version };
  const [saved] = await s.q.insert(t).values({ ...row, hmac: mac(row, key).toString("hex") })
    .onConflictDoNothing().returning({ signed_at: t.signed_at });
  if (!saved) throw new AppError("Decision already signed");
  return { ...saved, actor };
}

type Proof = { state: "none" } | ({ person_id: number; signed_at: string } &
  ({ state: "signed"; confirmation: string } | { state: "unverified" }));

export async function verifySignatures(s: Store, releaseId: string, keyring: SigningKeys | null) {
  const current = await newest(s, releaseId);
  if (!current) return;
  const t = s.t.snapshotSignature;
  const rows: Record<Signature["decision"], Proof> = { plan_signed: { state: "none" }, sign_pack_v2: { state: "none" } };
  let missingKey = false;
  for (const row of await s.q.select().from(t).where(eq(t.snapshot_id, current.snapshot))) {
    const key = keyring?.keys.get(row.key_id);
    if (!key?.trim()) missingKey = true;
    const valid = key?.trim() && row.record_version === current.version && /^[a-f0-9]{64}$/.test(row.hmac) &&
      timingSafeEqual(mac(row, key), Buffer.from(row.hmac, "hex"));
    const signer = { person_id: row.person_id, signed_at: row.signed_at };
    // Bind the Solo notice to this exact verified signature without exposing its stored MAC.
    rows[row.decision] = valid
      ? { ...signer, state: "signed", confirmation: createHash("sha256").update("solo-confirmation:" + row.hmac).digest("hex") }
      : { ...signer, state: "unverified" };
  }
  return { ...current, rows, missingKey };
}

type Facts = {
  snapshot?: string;
  version?: string;
  packageSignedFor?: string;
  packSignedFor?: string;
  error?: string;
};

export async function signedFor(db: Store, releaseId: string, keyring: SigningKeys | null): Promise<Facts> {
  return db.txn("snapshot.verify", async s => {
    const { initiativeRelease: r } = s.t;
    const [release] = await lockIntakeRows(s, s.q.select().from(r).where(eq(r.id, releaseId)), "share");
    if (!release || release.stage !== 4 || release.state !== "active") return {};
    const proof = await verifySignatures(s, releaseId, keyring);
    if (!proof) return {};
    const { snapshot, version, rows, missingKey } = proof;
    const facts: Facts = { snapshot, version };
    if (missingKey) facts.error = "cannot verify: signing key not set";
    if (rows.plan_signed.state === "signed") facts.packageSignedFor = snapshot;
    if (rows.sign_pack_v2.state === "signed") facts.packSignedFor = snapshot;
    return facts;
  });
}
