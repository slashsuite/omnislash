import type { Store } from "../../../../cli/src/db/store.ts";
import { sql } from "../../../../cli/src/db/orm.ts";
import { type GateRequest, staleGate as stale, eligibility, openChecks, passingPackage, separate, signAtGate, unverifiable } from "../../../../cli/src/sign-gate.ts";
import { verifySignatures, type SignatureRequest } from "../../../../cli/src/snapshot-signature.ts";
import type { scopedGateView } from "../../../../cli/src/scoped-gate.ts";
import { mayDecide, resolveActor } from "../../../../cli/src/staff.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";
import { loadSigningKey } from "./signing-key.server.ts";

export async function frozenBy(store: Store, key: string, actor: string, smoke: boolean) {
  if (actor.includes("@")) return "Staff member";
  if (!actor.startsWith("person:")) return actor;
  const id = Number(actor.slice(7));
  if (smoke || actor !== "person:" + id || !Number.isSafeInteger(id) || id <= 0) return "Staff member";
  const initiative = await store.q.query.initiative.findFirst({
    columns: { smoke_run_id: true }, where: (i, { eq }) => eq(i.key, key),
  });
  if (initiative?.smoke_run_id !== null) return "Staff member";
  const row = await store.q.query.signinPerson.findFirst({
    columns: { name: true }, where: (person, { eq }) => eq(person.id, id),
  });
  const name = row?.name.trim();
  return name && /^[\p{L}][\p{L}\p{M} .’'-]*$/u.test(name) ? name : "Staff member";
}

type Session = { person: { personId: number; staff: unknown }; smoke: boolean };
const missing = "Signing is off until the signing key is set.";
const failed = "Signing is not available because the signing key could not be read. Ask an administrator to check it.";
const denied = "You cannot sign this part.";
const unknown = "Could not confirm the signature. Reload the gate before trying again.";

// PostgreSQL text cannot decode an escaped NUL or a lone surrogate. Match these
// escapes and surrogate pairs, leaving escaped backslashes intact.
const postgresUnicodeEscapes = String.raw`(?<!\\)((?:\\\\)*)\\u(?:0000|[dD][89a-fA-F][0-9a-fA-F]{2})`;

async function readKey(store: Store, load: typeof loadSigningKey) {
  try {
    const keyring = await load(store);
    return keyring ? { key: "ready", keyring, error: null } as const : { key: "missing", keyring, error: missing } as const;
  } catch {
    return { key: "failed", keyring: null, error: failed } as const;
  }
}

async function soloHistory(s: Store, proof: NonNullable<Awaited<ReturnType<typeof verifySignatures>>>) {
  const { plan_signed: owner, sign_pack_v2: officer } = proof.rows;
  if (owner.state !== "signed" || officer.state !== "signed" || owner.person_id !== officer.person_id) return false;
  const target = "snapshot:" + proof.snapshot;
  const events = await s.q.query.event.findMany({
    columns: { payload: true },
    where: (e, { and, eq, gte }) => {
      // Guard parsing in the expression itself. The last target wins, as in JSON.parse.
      // A replacement longer than the target can never make a different target match.
      const replacement = String.raw`\1` + "~".repeat(target.length + 1);
      const journalTarget = s.kind === "postgres"
        ? sql`case when pg_input_is_valid(${e.payload}, 'json') then
                regexp_replace(${e.payload}, ${postgresUnicodeEscapes}, ${replacement}, 'g')::json ->> 'target'
              end collate "C"`
        : sql`(select value from json_each(case when instr(${e.payload}, char(0)) = 0 and json_valid(${e.payload})
                                               then ${e.payload} end)
               where key = 'target' order by id desc limit 1) collate binary`;
      return and(eq(e.source, "jasper"), eq(e.type, "jasper.write"), eq(e.actor, "person:" + owner.person_id),
        gte(e.ts, [owner.signed_at, officer.signed_at].sort()[1]!), eq(journalTarget, target));
    },
  });
  return events.some(({ payload }) => {
    try {
      const row = JSON.parse(payload ?? "");
      return row.solo === true && row.target === target && row.person_id === owner.person_id &&
        ((row.write === "snapshot.plan_signed" && owner.signed_at >= officer.signed_at) ||
         (row.write === "snapshot.sign_pack_v2" && officer.signed_at >= owner.signed_at));
    } catch { return false; }
  });
}

export async function gateSigning(store: Store, session: Session, view: Awaited<ReturnType<typeof scopedGateView>>, loadKey = loadSigningKey) {
  const { key, keyring, error } = await readKey(store, loadKey);
  const releaseId = view.release.id;
  const initiative = releaseId.split("/")[0]!;
  const proof = await verifySignatures(store, releaseId, keyring);
  if (!proof || proof.snapshot !== view.snapshot?.id) return null;
  const directory = staffDirectoryFor(store);
  const who = { personId: session.person.personId };
  const project = await store.q.query.initiative.findFirst({ where: (i, { eq }) => eq(i.key, initiative) });
  const active = view.atGate && session.person.staff && !session.smoke && project?.smoke_run_id === null;
  const actor = active ? await resolveActor(store, directory, who, { releaseId }) : null;
  const refusal = active ? await resolveActor(store, directory, who, { releaseId, decision: "refuse_plan" }) : null;
  const passing = await passingPackage(store, proof.snapshot);
  const card = async (decision: SignatureRequest["decision"]) => {
    const row = proof.rows[decision];
    const access = await eligibility(store, proof, actor, who.personId, decision);
    const reason = error ?? (!passing ? openChecks : row.state === "unverified" ? unverifiable :
      row.state === "signed" ? "Already signed." : access.reason);
    return { state: row.state, role: access.role, canSign: !reason, disabledReason: reason, solo: access.solo && !reason,
      soloConfirmation: reason ? null : access.confirmation ?? null,
      name: row.state === "signed" ? await frozenBy(store, initiative, "person:" + row.person_id, session.smoke) : null,
      date: row.state === "signed" ? row.signed_at : null };
  };
  return { key, error, version: proof.version, canRefuse: !!refusal && mayDecide(refusal, "refuse_plan"),
    plan_signed: await card("plan_signed"), sign_pack_v2: await card("sign_pack_v2"), solo: await soloHistory(store, proof) };
}

export async function writeSignature(store: Store, session: Session | null, data: GateRequest, loadKey = loadSigningKey) {
  if (!session?.person.staff || session.smoke) return { error: denied };
  if (!data || typeof data.releaseId !== "string" || typeof data.snapshotId !== "string" ||
    typeof data.expectedVersion !== "string" || !["live", "test"].includes(data.workspace) ||
    (data.soloConfirmation != null && typeof data.soloConfirmation !== "string") ||
    !["plan_signed", "sign_pack_v2"].includes(data.decision)) return { error: stale };
  const { keyring, error } = await readKey(store, loadKey);
  if (!keyring) return { error };
  try {
    await signAtGate(store, { directory: staffDirectoryFor(store), keyring }, { personId: session.person.personId }, data);
    return { error: null };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if ([openChecks, separate, unverifiable, stale].includes(message)) return { error: message };
    if (["Expected the newest snapshot and version", "Decision already signed", "Expected an active Scoped release in this workspace"].includes(message))
      return { error: stale };
    if (["Decision role required", "Signature authority required", "not an active staff member"].includes(message)) return { error: denied };
    return { error: unknown };
  }
}
