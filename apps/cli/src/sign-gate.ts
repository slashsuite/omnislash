import { signatureCheck, type ReleaseFacts } from "../../../platform/state-machine/src/release-checks.ts";
import type { Store } from "./db/store.ts";
import { AppError } from "./errors.ts";
import { jasperWrite } from "./jasper-write.ts";
import { showSnapshot } from "./package-snapshot.ts";
import { moveRelease } from "./releases.ts";
import { snapshotChecks } from "./scoped-gate.ts";
import { saveSignature, signingKey, verifySignatures, type SignatureRequest, type SigningKeys } from "./snapshot-signature.ts";
import { mayDecide, type resolveActor, soloPerson, type StaffDirectory } from "./staff.ts";

export type GateRequest = SignatureRequest & { soloConfirmation?: string | null };
export const staleGate = "This package changed. Reload the gate before you sign.";
export const openChecks = "This package has open checks. Return it to Scoping and freeze it again.";
export const unverifiable = "Cannot verify a signature. Return the package to Scoping and freeze it again.";
export const separate = "A different person must sign this part.";

export async function passingPackage(s: Store, snapshotId: string) {
  const { items } = await showSnapshot(s, snapshotId);
  const checks = snapshotChecks(items);
  // The display can reconstruct earlier packages. Signing needs every original result, including staff approval.
  const recorded = items.filter(i => i.source === "check");
  return checks.length === 13 && recorded.length === checks.length && checks.every(check => {
    const row = recorded.find(i => i.key === check.id)?.content;
    return check.state === "pass" && row?.id === check.id && row.pass === true &&
      typeof row.label === "string" && !!row.label.trim() && Array.isArray(row.gaps) && !row.gaps.length;
  });
}

type Proof = NonNullable<Awaited<ReturnType<typeof verifySignatures>>>;
type Actor = Awaited<ReturnType<typeof resolveActor>>;

export async function eligibility(s: Store, proof: Proof, actor: Actor, personId: number, decision: SignatureRequest["decision"]) {
  const role = !!actor && (decision === "plan_signed" ? actor.roles.includes("business_owner") : mayDecide(actor, decision));
  const other = proof.rows[decision === "plan_signed" ? "sign_pack_v2" : "plan_signed"];
  if (!actor || !role) return { role, solo: false, reason: "Signature authority required" };
  if (other.state === "unverified") return { role, solo: false, reason: unverifiable };
  const p = s.t.signinPerson;
  const people = await s.q.select({ id: p.id, email: p.email }).from(p);
  const unique = (id: number) => {
    const email = people.find(person => person.id === id)?.email?.trim().toLowerCase();
    return email && people.filter(person => person.email?.trim().toLowerCase() === email).length === 1 ? email : null;
  };
  if (unique(personId) !== actor.email || (other.state === "signed" && !unique(other.person_id)))
    return { role, solo: false, reason: separate };
  if (other.state === "none" || other.person_id !== personId) return { role, solo: false, reason: null };
  const solo = actor.roles.includes("business_owner") && actor.companyRoles.includes("io") &&
    await soloPerson(s, proof.snapshot.split("/")[0]!) === actor.email;
  return { role, solo, reason: solo ? null : separate, confirmation: solo ? other.confirmation : null };
}

export async function signAtGate(db: Store, deps: { directory: StaffDirectory; keyring: SigningKeys | null },
  caller: { personId: number }, request: GateRequest) {
  const { decision, snapshotId, releaseId } = request;
  signingKey(deps, decision);
  return jasperWrite(db, deps, caller, {
    name: "snapshot." + decision, target: "snapshot:" + snapshotId, texts: {}, releaseId, decision,
  }, async (s, stamp) => {
    const { signed_at, actor } = await saveSignature(s, stamp, deps, request);
    if (!await passingPackage(s, snapshotId)) throw new AppError(openChecks);
    const proof = await verifySignatures(s, releaseId, deps.keyring);
    if (!proof || proof.snapshot !== snapshotId || proof.rows[decision].state !== "signed") throw new AppError(unverifiable);
    const access = await eligibility(s, proof, actor, caller.personId, decision);
    if (access.reason) throw new AppError(access.reason);
    if (access.solo && request.soloConfirmation !== access.confirmation) throw new AppError(staleGate);
    const checks = signatureCheck({
      snapshot: snapshotId,
      ...(proof.rows.plan_signed.state === "signed" && { packageSignedFor: snapshotId }),
      ...(proof.rows.sign_pack_v2.state === "signed" && { packSignedFor: snapshotId }),
    } as ReleaseFacts);
    const approved = checks.length > 0 && checks.every(check => check.pass);
    if (approved) {
      if (access.solo) stamp.solo = true;
      await moveRelease(s, releaseId, { fromStage: 4, toStage: 5 });
    }
    return { signed_at, approved };
  });
}
