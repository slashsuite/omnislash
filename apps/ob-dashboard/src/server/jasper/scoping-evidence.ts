import type { Store } from "../../../../cli/src/db/store.ts";
import { assignEvidence, confirmEvidence, displayName } from "../../../../cli/src/scoping-evidence.ts";
import { staffDirectoryFor } from "../../../../cli/src/staff-admin.ts";

type Session = { person: { personId: number; staff: unknown }; smoke: boolean } | null;

export async function evidenceOwners(s: Store) {
  const p = s.t.signinPerson;
  const people = (await s.q.select({ id: p.id, name: p.name, subject: p.google_sub }).from(p))
    .filter(person => person.subject !== "jasper-smoke")
    .map(({ id, name }) => ({ id, name: displayName(name, id) }))
    .sort((a,b) => a.name.localeCompare(b.name) || a.id - b.id);
  return people.map(({ id, name }, i) => ({ id,
    name: people[i-1]?.name === name || people[i+1]?.name === name ? name + " (" + id + ")" : name }));
}

function writer<T>(save: (s: Store, directory: ReturnType<typeof staffDirectoryFor>, id: number, input: T) => Promise<void>) {
  return async (s: Store, session: Session, input: T) => {
    if (!session?.person.staff || session.smoke) return { error: "Sign in as active staff." };
    try {
      await save(s, staffDirectoryFor(s), session.person.personId, input);
      return { error: null };
    } catch (error) {
      if (error instanceof Error && error.message === "Inactive owner")
        return { error: "Choose an active staff member." };
      return { error: "Could not save evidence. Check your access and reload Scoping before trying again." };
    }
  };
}
export const writeAssignment = writer(assignEvidence);
export const writeConfirmation = writer(confirmEvidence);
