import { findSigninSession } from "../../../../cli/src/jasper-signin.ts";
import { resolveActor, type StaffDirectory } from "../../../../cli/src/staff.ts";

type Db = Parameters<typeof findSigninSession>[0];
export type SessionStaff = Awaited<ReturnType<typeof resolveActor>>;

/** The signed-in person with their base staff authority, read fresh on every call. */
export async function sessionPerson(db: Db, directory: StaffDirectory, token: string, domain: string) {
  const person = await findSigninSession(db, token, domain);
  if (!person) return null;
  const staff: SessionStaff = await resolveActor(db, directory, { personId: person.personId });
  return { ...person, staff };
}
