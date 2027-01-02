type Project = { workspace: "test" | "live"; key: string; actor_person_id: number };
type Personal = { kind: "personal"; person_id: number };
type Organization = { kind: "organization"; organization_key: string };
type Target = Project & (
  | { confirmed: true; owner: Personal | Organization }
  | { confirmed: false; owner: { kind: "unresolved" } }
);
type Assignment = Project & (
  | { kind: "personal-pm"; owner: Personal }
  | { kind: "organization-role" | "organization-grant"; owner: Organization; episode_id: string }
);
type Identity = { person_id: number; issuer: string; subject: string };
type Episode = Identity & { id: string; organization_key: string; removed_at: string | null };
type Work = Identity & { work_verified_at: string; disabled_at: string | null };
type Reservation = Identity & { verified_at: string; revoked_at: string | null };

function fields(value: unknown, keys: string[], closed = false): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && (!closed || Reflect.ownKeys(value).length === keys.length)
    && keys.every(key => Object.hasOwn(value, key));
}

function identifier(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function verified(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

const projectFields = ["workspace", "key", "actor_person_id", "owner"];
const identityFields = ["person_id", "issuer", "subject"];

/**
 * True means only that trusted snapshots match in scope. The caller must separately
 * prove a current verified session, trusted ownership and a current assignment
 * (including purpose, validity, qualifications and revocation), live directory
 * and account age, evidence revision and approvals, and revalidate at commit time.
 * This comparison cannot establish the existence or purpose of a role or grant.
 */
export function matchesProjectAssignmentScope(
  target: Target | null,
  assignment: Assignment | null,
  episode?: Episode | null,
  work?: Work | null,
  reservation?: Reservation | null,
): boolean {
  if (!target || !assignment || !fields(target, [...projectFields, "confirmed"], true)
    || target.confirmed !== true || (target.workspace !== "test" && target.workspace !== "live")
    || !identifier(target.key) || !Number.isSafeInteger(target.actor_person_id) || target.actor_person_id <= 0
    || target.workspace !== assignment.workspace || target.key !== assignment.key
    || target.actor_person_id !== assignment.actor_person_id) return false;

  const { owner, actor_person_id: actor } = target;
  if (owner?.kind === "personal") {
    return assignment.kind === "personal-pm" && fields(assignment, [...projectFields, "kind"], true)
      && fields(owner, ["kind", "person_id"], true) && owner.person_id === actor
      && fields(assignment.owner, ["kind", "person_id"], true)
      && assignment.owner.kind === "personal" && assignment.owner.person_id === actor;
  }

  if (owner?.kind !== "organization" || !fields(owner, ["kind", "organization_key"], true)
    || !identifier(owner.organization_key)
    || (assignment.kind !== "organization-role" && assignment.kind !== "organization-grant")
    || !fields(assignment, [...projectFields, "kind", "episode_id"], true)
    || !fields(assignment.owner, ["kind", "organization_key"], true)
    || assignment.owner.kind !== "organization" || assignment.owner.organization_key !== owner.organization_key
    || !identifier(assignment.episode_id) || !episode || !work || !reservation) return false;

  return fields(episode, [...identityFields, "id", "organization_key", "removed_at"])
    && fields(work, [...identityFields, "work_verified_at", "disabled_at"])
    && fields(reservation, [...identityFields, "verified_at", "revoked_at"])
    && episode.id === assignment.episode_id && episode.organization_key === owner.organization_key
    && episode.removed_at === null && work.disabled_at === null && reservation.revoked_at === null
    && verified(work.work_verified_at) && verified(reservation.verified_at)
    && identifier(work.subject) && work.subject !== "jasper-smoke"
    && [episode, work, reservation].every(record =>
      record.person_id === actor && record.issuer === "https://accounts.google.com" && record.subject === work.subject);
}
